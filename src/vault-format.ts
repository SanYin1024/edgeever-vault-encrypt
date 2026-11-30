import type { VaultCipherPayload } from "./crypto";

export const VAULT_PLUGIN_ID = "com.edgeever.vault-encrypt" as const;
export const VAULT_EMBED_TYPE = "vault-lock" as const;
export const VAULT_CIPHER_LANG = "edgeever-vault" as const;

export interface VaultEmbedData {
  v: 1;
  noteId: string;
  encryptedAt: string;
  length: number;
}

const VAULT_FENCE_REGEX = /```edgeever-vault[ \t]*\r?\n([^\r\n]+)\r?\n```/;

export const isValidCipherPayload = (value: unknown): value is VaultCipherPayload => {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.v === 1 &&
    obj.alg === "AES-256-GCM" &&
    obj.kdf === "PBKDF2-SHA256" &&
    typeof obj.iter === "number" &&
    typeof obj.salt === "string" &&
    obj.salt.length > 0 &&
    typeof obj.iv === "string" &&
    obj.iv.length > 0 &&
    typeof obj.ct === "string" &&
    obj.ct.length > 0
  );
};

export const parseVaultPayload = (markdown: string): VaultCipherPayload | null => {
  if (!markdown) return null;
  const match = VAULT_FENCE_REGEX.exec(markdown);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[1].trim());
    return isValidCipherPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const isEncryptedMarkdown = (markdown: string): boolean => {
  return parseVaultPayload(markdown) !== null;
};

const generateEmbedId = (): string => {
  if (globalThis.crypto?.randomUUID) {
    return `vault_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `vault_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};

/**
 * 将密文封装为 EdgeEver 标准 Markdown：
 * 1. 顶部 edgeever-plugin-embed 锁屏卡片（宿主自动渲染自定义解锁 UI）
 * 2. 下方 edgeever-vault 密文代码块（支持任意长度文章，不受 embed data 64 KiB 上限约束）
 */
export const formatEncryptedMarkdown = (options: {
  pluginId?: string;
  noteId: string;
  payload: VaultCipherPayload;
  plainLength: number;
  encryptedAt?: string;
}): string => {
  const pluginId = options.pluginId || VAULT_PLUGIN_ID;
  const encryptedAt = options.encryptedAt || new Date().toISOString();
  const embedData: VaultEmbedData = {
    v: 1,
    noteId: options.noteId,
    encryptedAt,
    length: options.plainLength,
  };
  const embedAttrs = {
    id: generateEmbedId(),
    pluginId,
    type: VAULT_EMBED_TYPE,
    resourceId: options.noteId,
    previewResourceId: "",
    title: "🔒 已加密笔记（由笔记加密保险箱保护）",
    dataJson: JSON.stringify(embedData),
  };

  return [
    "```edgeever-plugin-embed",
    JSON.stringify(embedAttrs),
    "```",
    "",
    `\`\`\`${VAULT_CIPHER_LANG}`,
    JSON.stringify(options.payload),
    "```",
    "",
  ].join("\n");
};
