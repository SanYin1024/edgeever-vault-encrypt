/**
 * 客户端端到端加密核心（Web Crypto API: PBKDF2-SHA256 + AES-256-GCM）
 */

export const VAULT_FORMAT_VERSION = 1 as const;
export const DEFAULT_KDF_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const VERIFIER_MAGIC = "EDGEEVER_VAULT_MASTER_VERIFIER_V1";

export interface VaultCipherPayload {
  v: 1;
  alg: "AES-256-GCM";
  kdf: "PBKDF2-SHA256";
  iter: number;
  salt: string;
  iv: string;
  ct: string;
}

export class VaultDecryptionError extends Error {
  constructor(message = "解密失败：密码错误或密文已损坏") {
    super(message);
    this.name = "VaultDecryptionError";
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const getCrypto = (): Crypto => {
  const c = globalThis.crypto;
  if (!c?.subtle) {
    throw new Error("当前运行环境不支持 Web Crypto API，无法执行加密操作。");
  }
  return c;
};

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
};

export const base64ToBytes = (base64: string): Uint8Array => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const deriveAesKey = async (
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> => {
  const cryptoApi = getCrypto();
  const keyMaterial = await cryptoApi.subtle.importKey(
    "raw",
    textEncoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return cryptoApi.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
};

export const encryptText = async (
  plaintext: string,
  password: string,
  iterations = DEFAULT_KDF_ITERATIONS
): Promise<VaultCipherPayload> => {
  if (!password) {
    throw new Error("密码不能为空");
  }
  const cryptoApi = getCrypto();
  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveAesKey(password, salt, iterations);
  const encrypted = await cryptoApi.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    textEncoder.encode(plaintext)
  );
  return {
    v: VAULT_FORMAT_VERSION,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iter: iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(encrypted)),
  };
};

export const decryptText = async (
  payload: VaultCipherPayload,
  password: string
): Promise<string> => {
  if (!password) {
    throw new VaultDecryptionError("请输入主密码");
  }
  if (
    !payload ||
    payload.v !== VAULT_FORMAT_VERSION ||
    payload.alg !== "AES-256-GCM" ||
    payload.kdf !== "PBKDF2-SHA256" ||
    typeof payload.iter !== "number" ||
    payload.iter < 10_000
  ) {
    throw new VaultDecryptionError("密文格式不受支持或已损坏");
  }
  try {
    const cryptoApi = getCrypto();
    const salt = base64ToBytes(payload.salt);
    const iv = base64ToBytes(payload.iv);
    const ct = base64ToBytes(payload.ct);
    const key = await deriveAesKey(password, salt, payload.iter);
    const decrypted = await cryptoApi.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ct)
    );
    return textDecoder.decode(decrypted);
  } catch {
    throw new VaultDecryptionError("解密失败：主密码不正确或密文已被篡改");
  }
};

export const createMasterVerifier = async (
  password: string,
  iterations = DEFAULT_KDF_ITERATIONS
): Promise<string> => {
  const payload = await encryptText(VERIFIER_MAGIC, password, iterations);
  return JSON.stringify(payload);
};

export const verifyMasterPassword = async (
  verifierJson: string,
  password: string
): Promise<boolean> => {
  try {
    const payload = JSON.parse(verifierJson) as VaultCipherPayload;
    const decrypted = await decryptText(payload, password);
    return decrypted === VERIFIER_MAGIC;
  } catch {
    return false;
  }
};
