import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createMasterVerifier,
  decryptText,
  encryptText,
  VaultDecryptionError,
  verifyMasterPassword,
} from "../src/crypto.ts";
import { renderSafeMarkdownHtml } from "../src/markdown-preview.ts";
import {
  formatEncryptedMarkdown,
  isEncryptedMarkdown,
  parseVaultPayload,
} from "../src/vault-format.ts";
import { VaultService } from "../src/vault-service.ts";

// 与 EdgeEver packages/shared/src/plugin-embed.ts 完全一致的宿主校验正则
const HOST_EMBED_FENCE_PATTERN = /^```edgeever-plugin-embed[ \t]*\n([^\n]+)\n```(?:\n|$)/;

function createMockContext(seedNotes = [], seedNotebooks = []) {
  const notes = new Map(seedNotes.map((n) => [n.id, { ...n }]));
  const notebooks = [...seedNotebooks];
  const storage = new Map();
  const secrets = new Map();
  const settings = new Map([
    ["session_timeout_minutes", 15],
    ["include_sub_notebooks", true],
    ["auto_notify_unencrypted", true],
  ]);
  const createdPlaintexts = [];
  let seq = 1;

  const context = {
    pluginId: "com.edgeever.vault-encrypt",
    notes: {
      async query() {
        const list = [...notes.values()];
        return { notes: list, totalCount: list.length, nextOffset: null };
      },
      async queryContent() {
        const list = [...notes.values()];
        return { notes: list, totalCount: list.length, nextOffset: null };
      },
      async get(noteId) {
        const note = notes.get(noteId);
        if (!note) throw new Error(`Note not found: ${noteId}`);
        return { ...note };
      },
      async create(input) {
        createdPlaintexts.push(input.contentMarkdown ?? "");
        const id = `note_created_${seq++}`;
        const note = {
          kind: "text",
          id,
          notebookId: input.notebookId,
          title: input.title ?? null,
          excerpt: "",
          tags: input.tags ?? [],
          isPinned: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          contentJson: null,
          revision: 1,
          contentMarkdown: input.contentMarkdown ?? "",
          contentText: "",
          contentHash: "hash",
        };
        notes.set(id, note);
        return { ...note };
      },
      async update(noteId, input) {
        const current = notes.get(noteId);
        if (!current) throw new Error(`Note not found: ${noteId}`);
        const next = {
          ...current,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.contentMarkdown !== undefined ? { contentMarkdown: input.contentMarkdown } : {}),
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        notes.set(noteId, next);
        return { ...next };
      },
    },
    notebooks: {
      async list() {
        return [...notebooks];
      },
    },
    tags: {
      async list() {
        const counts = new Map();
        for (const n of notes.values()) {
          for (const t of n.tags) {
            counts.set(t, (counts.get(t) ?? 0) + 1);
          }
        }
        return [...counts.entries()].map(([name, noteCount]) => ({ name, noteCount }));
      },
    },
    commands: { register: () => () => {} },
    events: { on: () => () => {} },
    storage: {
      async get(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      async set(key, value) {
        storage.set(key, value);
      },
      async remove(key) {
        storage.delete(key);
      },
    },
    secrets: {
      async get(key) {
        return secrets.has(key) ? secrets.get(key) : null;
      },
      async set(key, value) {
        secrets.set(key, value);
      },
      async remove(key) {
        secrets.delete(key);
      },
    },
    editor: {
      async getDocument() {
        return null;
      },
      async editMarkdown() {
        throw new Error("not implemented");
      },
      async insertEmbed() {
        throw new Error("not implemented");
      },
      embeds: { register: () => () => {} },
    },
    settings: {
      async get(key) {
        return settings.has(key) ? settings.get(key) : null;
      },
      async set(key, value) {
        settings.set(key, value);
      },
      async remove(key) {
        settings.delete(key);
      },
    },
    ui: {
      showNotice() {},
      async openNote() {},
      panels: {
        register: () => () => {},
        async open() {},
      },
    },
  };

  return { context, notes, createdPlaintexts };
}

test("AES-256-GCM 加密解密往返与篡改防护", async () => {
  const plaintext = "# 机密计划 🔒\n\n第一行中文内容\n- [x] 测试 Emoji 🚀\n".repeat(20);
  const payload = await encryptText(plaintext, "my-secret-pass", 20_000);
  const decrypted = await decryptText(payload, "my-secret-pass");
  assert.equal(decrypted, plaintext);

  await assert.rejects(() => decryptText(payload, "wrong-pass"), VaultDecryptionError);

  const tampered = { ...payload, ct: `${payload.ct.slice(0, -4)}AAAA` };
  await assert.rejects(() => decryptText(tampered, "my-secret-pass"), VaultDecryptionError);
});

test("主密码 Verifier 校验", async () => {
  const verifier = await createMasterVerifier("master-2026", 20_000);
  assert.equal(await verifyMasterPassword(verifier, "master-2026"), true);
  assert.equal(await verifyMasterPassword(verifier, "master-wrong"), false);
});

test("密文 Markdown 符合 EdgeEver 宿主 plugin-embed 规范且可正确解析", async () => {
  const payload = await encryptText("hello vault", "pass1234", 20_000);
  const md = formatEncryptedMarkdown({
    noteId: "note-42",
    payload,
    plainLength: 11,
  });

  const embedMatch = HOST_EMBED_FENCE_PATTERN.exec(md);
  assert.ok(embedMatch, "必须以单行 JSON 的 edgeever-plugin-embed 代码块开头");
  const attrs = JSON.parse(embedMatch[1]);
  assert.equal(attrs.pluginId, "com.edgeever.vault-encrypt");
  assert.equal(attrs.type, "vault-lock");
  assert.equal(attrs.resourceId, "note-42");
  assert.equal(JSON.parse(attrs.dataJson).noteId, "note-42");

  assert.equal(isEncryptedMarkdown(md), true);
  const parsed = parseVaultPayload(md);
  assert.deepEqual(parsed, payload);
});

test("按分类（含子笔记本）与标签批量加解密，自动跳过特殊笔记", async () => {
  const { context, notes } = createMockContext(
    [
      { kind: "text", id: "n1", notebookId: "nb-root", title: "日记1", tags: [], contentMarkdown: "秘密日记1" },
      { kind: "text", id: "n2", notebookId: "nb-child", title: "日记2", tags: ["private"], contentMarkdown: "秘密日记2" },
      { kind: "mind-map", id: "n3", notebookId: "nb-root", title: "导图", tags: ["private"], contentMarkdown: "{}" },
      { kind: "text", id: "n4", notebookId: "nb-other", title: "标签保密", tags: ["secret"], contentMarkdown: "标签秘密" },
    ],
    [
      { id: "nb-root", parentId: null, name: "私密日记", memoCount: 2 },
      { id: "nb-child", parentId: "nb-root", name: "2026年", memoCount: 1 },
      { id: "nb-other", parentId: null, name: "工作", memoCount: 1 },
    ]
  );

  const vault = new VaultService(context);
  await vault.setupMasterPassword("pass-1234");

  // 批量加密父笔记本（应覆盖子笔记本并跳过 mind-map）
  const nbRes = await vault.batchEncryptNotebook("nb-root");
  assert.equal(nbRes.processed, 2);
  assert.equal(nbRes.skippedSpecial, 1);
  assert.equal(isEncryptedMarkdown(notes.get("n1").contentMarkdown), true);
  assert.equal(isEncryptedMarkdown(notes.get("n2").contentMarkdown), true);
  assert.equal(notes.get("n3").contentMarkdown, "{}");
  assert.equal(isEncryptedMarkdown(notes.get("n4").contentMarkdown), false);

  // 批量加密标签 #secret
  const tagRes = await vault.batchEncryptTag("secret");
  assert.equal(tagRes.processed, 1);
  assert.equal(isEncryptedMarkdown(notes.get("n4").contentMarkdown), true);

  // 解密读取 n2 校验明文
  const plain2 = await vault.decryptNoteContent(notes.get("n2"));
  assert.equal(plain2, "秘密日记2");

  // 批量永久解密标签 #secret
  const decTagRes = await vault.batchDecryptTag("secret");
  assert.equal(decTagRes.processed, 1);
  assert.equal(notes.get("n4").contentMarkdown, "标签秘密");

  vault.dispose();
});

test("新建加密笔记全程不落盘明文 & 两阶段修改主密码", async () => {
  const { context, notes, createdPlaintexts } = createMockContext(
    [],
    [{ id: "nb-1", parentId: null, name: "保险箱", memoCount: 0 }]
  );
  const vault = new VaultService(context);
  await vault.setupMasterPassword("old-pass");

  const created = await vault.createEncryptedNote({
    notebookId: "nb-1",
    title: "银行卡备忘",
    plaintext: "超级机密内容 9999",
    tags: ["finance"],
  });

  // 确认 create 调用中从未传入明文
  assert.equal(createdPlaintexts[0].includes("超级机密内容"), false);
  assert.equal(isEncryptedMarkdown(notes.get(created.id).contentMarkdown), true);

  // 修改主密码
  const changed = await vault.changeMasterPassword("old-pass", "new-pass-888");
  assert.equal(changed.reencrypted, 1);

  // 锁定后用旧密码无法解锁，新密码可解锁并解密原文
  vault.lock();
  assert.equal(await vault.unlock("old-pass"), false);
  assert.equal(await vault.unlock("new-pass-888"), true);
  assert.equal(await vault.decryptNoteContent(notes.get(created.id)), "超级机密内容 9999");

  vault.dispose();
});

test("Markdown 预览渲染与 XSS 防护", () => {
  const html = renderSafeMarkdownHtml(
    '# 标题\n\n<script>alert(1)</script>\n\n[危险链接](javascript:alert(1))\n\n[安全链接](https://example.com)'
  );
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("&lt;script&gt;"), true);
  assert.equal(html.includes("javascript:"), false);
  assert.equal(html.includes('href="https://example.com"'), true);
});

test("manifest.json 符合 EdgeEver 宿主校验规则", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.match(manifest.id, /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/);
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  assert.equal(manifest.apiVersion, "2");
  assert.equal(manifest.settingsUi, "host");
  for (const field of manifest.settings?.fields ?? []) {
    assert.match(field.key, /^[a-z][a-z0-9._-]*$/);
  }
});
