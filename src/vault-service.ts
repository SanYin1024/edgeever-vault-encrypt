import {
  createMasterVerifier,
  decryptText,
  encryptText,
  verifyMasterPassword,
} from "./crypto.ts";
import type {
  PluginContext,
  PluginNote,
  PluginNotebook,
  PluginNoteSummary,
  PluginTag,
} from "./plugin-types.ts";
import {
  formatEncryptedMarkdown,
  isEncryptedMarkdown,
  parseVaultPayload,
} from "./vault-format.ts";

const MASTER_VERIFIER_SECRET_KEY = "vault.master.verifier";
const RULES_STORAGE_KEY = "vault.protection.rules";
const QUERY_PAGE_SIZE = 200;

export interface ProtectionRules {
  notebookIds: string[];
  tags: string[];
}

export interface BatchResult {
  processed: number;
  skippedEncrypted: number;
  skippedPlain: number;
  skippedSpecial: number;
  failed: number;
}

export interface VaultOverview {
  notebooks: PluginNotebook[];
  tags: PluginTag[];
  rules: ProtectionRules;
  encryptedNotes: PluginNote[];
  protectedUnencryptedNotes: PluginNote[];
  protectedSpecialCount: number;
}

export interface VaultSettings {
  sessionTimeoutMinutes: number;
  includeSubNotebooks: boolean;
  autoNotifyUnencrypted: boolean;
}

type SessionListener = () => void;

export class VaultService {
  private readonly context: PluginContext;
  private unlockedPassword: string | null = null;
  private lockTimer: ReturnType<typeof setTimeout> | null = null;
  private expiresAt: number | null = null;
  private readonly listeners = new Set<SessionListener>();
  private readonly selfUpdatingNoteIds = new Set<string>();

  constructor(context: PluginContext) {
    this.context = context;
  }

  // ===== 会话与主密码管理 =====

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // 忽略单个 UI 监听器的异常
      }
    }
  }

  async getSettings(): Promise<VaultSettings> {
    const [timeoutRaw, includeSubRaw, autoNotifyRaw] = await Promise.all([
      this.context.settings.get("session_timeout_minutes"),
      this.context.settings.get("include_sub_notebooks"),
      this.context.settings.get("auto_notify_unencrypted"),
    ]);
    const timeoutNum = typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) ? timeoutRaw : 15;
    return {
      sessionTimeoutMinutes: Math.max(1, Math.min(240, Math.round(timeoutNum))),
      includeSubNotebooks: typeof includeSubRaw === "boolean" ? includeSubRaw : true,
      autoNotifyUnencrypted: typeof autoNotifyRaw === "boolean" ? autoNotifyRaw : true,
    };
  }

  async hasMasterPassword(): Promise<boolean> {
    const verifier = await this.context.secrets.get(MASTER_VERIFIER_SECRET_KEY);
    return Boolean(verifier);
  }

  isUnlocked(): boolean {
    if (!this.unlockedPassword) return false;
    if (this.expiresAt !== null && Date.now() >= this.expiresAt) {
      this.lock();
      return false;
    }
    return true;
  }

  getRemainingSeconds(): number {
    if (!this.isUnlocked() || this.expiresAt === null) return 0;
    return Math.max(0, Math.ceil((this.expiresAt - Date.now()) / 1000));
  }

  getUnlockedPassword(): string | null {
    if (!this.isUnlocked()) return null;
    void this.touchSession();
    return this.unlockedPassword;
  }

  async setupMasterPassword(password: string): Promise<void> {
    if (password.length < 4) {
      throw new Error("主密码长度至少需要 4 位");
    }
    const verifier = await createMasterVerifier(password);
    await this.context.secrets.set(MASTER_VERIFIER_SECRET_KEY, verifier);
    await this.setSessionPassword(password);
  }

  async unlock(password: string): Promise<boolean> {
    const verifier = await this.context.secrets.get(MASTER_VERIFIER_SECRET_KEY);
    if (!verifier) {
      throw new Error("尚未设置主密码，请先设置主密码");
    }
    const ok = await verifyMasterPassword(verifier, password);
    if (!ok) return false;
    await this.setSessionPassword(password);
    return true;
  }

  private async setSessionPassword(password: string): Promise<void> {
    const settings = await this.getSettings();
    const ttlMs = settings.sessionTimeoutMinutes * 60_000;
    this.unlockedPassword = password;
    this.expiresAt = Date.now() + ttlMs;
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = setTimeout(() => {
      this.lock();
    }, ttlMs);
    this.emitChange();
  }

  async touchSession(): Promise<void> {
    if (!this.unlockedPassword) return;
    await this.setSessionPassword(this.unlockedPassword);
  }

  lock(): void {
    const wasUnlocked = this.unlockedPassword !== null;
    this.unlockedPassword = null;
    this.expiresAt = null;
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    if (wasUnlocked) {
      this.emitChange();
    }
  }

  dispose(): void {
    this.lock();
    this.listeners.clear();
  }

  // ===== 分类（笔记本）与标签保护规则 =====

  async getRules(): Promise<ProtectionRules> {
    const saved = await this.context.storage.get<ProtectionRules>(RULES_STORAGE_KEY);
    return {
      notebookIds: Array.isArray(saved?.notebookIds)
        ? saved.notebookIds.filter((id): id is string => typeof id === "string")
        : [],
      tags: Array.isArray(saved?.tags)
        ? saved.tags.filter((tag): tag is string => typeof tag === "string")
        : [],
    };
  }

  async saveRules(rules: ProtectionRules): Promise<void> {
    const normalized: ProtectionRules = {
      notebookIds: Array.from(new Set(rules.notebookIds)),
      tags: Array.from(new Set(rules.tags)),
    };
    await this.context.storage.set(RULES_STORAGE_KEY, normalized);
    this.emitChange();
  }

  async toggleNotebookProtection(notebookId: string): Promise<boolean> {
    const rules = await this.getRules();
    const exists = rules.notebookIds.includes(notebookId);
    const nextIds = exists
      ? rules.notebookIds.filter((id) => id !== notebookId)
      : [...rules.notebookIds, notebookId];
    await this.saveRules({ ...rules, notebookIds: nextIds });
    return !exists;
  }

  async toggleTagProtection(tagName: string): Promise<boolean> {
    const rules = await this.getRules();
    const exists = rules.tags.includes(tagName);
    const nextTags = exists
      ? rules.tags.filter((t) => t !== tagName)
      : [...rules.tags, tagName];
    await this.saveRules({ ...rules, tags: nextTags });
    return !exists;
  }

  expandProtectedNotebookIds(
    rootIds: readonly string[],
    notebooks: readonly PluginNotebook[],
    includeSubNotebooks: boolean
  ): Set<string> {
    const result = new Set<string>(rootIds);
    if (!includeSubNotebooks || rootIds.length === 0) {
      return result;
    }
    let added = true;
    while (added) {
      added = false;
      for (const nb of notebooks) {
        if (nb.parentId && result.has(nb.parentId) && !result.has(nb.id)) {
          result.add(nb.id);
          added = true;
        }
      }
    }
    return result;
  }

  isNoteMatchedByRules(
    note: Pick<PluginNoteSummary, "notebookId" | "tags">,
    expandedNotebookIds: ReadonlySet<string>,
    protectedTagSet: ReadonlySet<string>
  ): boolean {
    if (expandedNotebookIds.has(note.notebookId)) return true;
    for (const tag of note.tags) {
      if (protectedTagSet.has(tag)) return true;
    }
    return false;
  }

  isSelfUpdating(noteId: string): boolean {
    return this.selfUpdatingNoteIds.has(noteId);
  }

  private async withSelfUpdate<T>(noteId: string, fn: () => Promise<T>): Promise<T> {
    this.selfUpdatingNoteIds.add(noteId);
    try {
      return await fn();
    } finally {
      setTimeout(() => {
        this.selfUpdatingNoteIds.delete(noteId);
      }, 600);
    }
  }

  // ===== 笔记扫描与查询 =====

  async fetchAllNotesWithContent(): Promise<PluginNote[]> {
    const all: PluginNote[] = [];
    let offset = 0;
    while (true) {
      const page = await this.context.notes.queryContent({
        sort: "updated-desc",
        limit: QUERY_PAGE_SIZE,
        offset,
      });
      all.push(...page.notes);
      if (page.nextOffset === null || page.notes.length === 0) break;
      offset = page.nextOffset;
    }
    return all;
  }

  async scanOverview(): Promise<VaultOverview> {
    const [notebooks, tags, rules, settings, allNotes] = await Promise.all([
      this.context.notebooks.list(),
      this.context.tags.list(),
      this.getRules(),
      this.getSettings(),
      this.fetchAllNotesWithContent(),
    ]);
    const expandedNbIds = this.expandProtectedNotebookIds(
      rules.notebookIds,
      notebooks,
      settings.includeSubNotebooks
    );
    const protectedTagSet = new Set(rules.tags);

    const encryptedNotes: PluginNote[] = [];
    const protectedUnencryptedNotes: PluginNote[] = [];
    let protectedSpecialCount = 0;

    for (const note of allNotes) {
      const encrypted = isEncryptedMarkdown(note.contentMarkdown);
      if (encrypted) {
        encryptedNotes.push(note);
        continue;
      }
      if (this.isNoteMatchedByRules(note, expandedNbIds, protectedTagSet)) {
        if (note.kind === "text") {
          protectedUnencryptedNotes.push(note);
        } else {
          protectedSpecialCount += 1;
        }
      }
    }

    return {
      notebooks,
      tags,
      rules,
      encryptedNotes,
      protectedUnencryptedNotes,
      protectedSpecialCount,
    };
  }

  // ===== 单篇加解密 =====

  async encryptNote(noteId: string, overridePlaintext?: string): Promise<PluginNote> {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("会话已锁定，请先输入主密码解锁");
    }
    const note = await this.context.notes.get(noteId);
    if (note.kind !== "text") {
      throw new Error("仅支持加密普通文本笔记，图表/表格/海报等特殊笔记暂不支持加密");
    }
    const sourceMarkdown = overridePlaintext ?? note.contentMarkdown;
    if (isEncryptedMarkdown(sourceMarkdown)) {
      return note;
    }
    const payload = await encryptText(sourceMarkdown, password);
    const encryptedMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId: note.id,
      payload,
      plainLength: sourceMarkdown.length,
    });
    return this.withSelfUpdate(note.id, async () => {
      return this.context.notes.update(note.id, {
        contentMarkdown: encryptedMarkdown,
      });
    });
  }

  async saveEncryptedNoteContent(
    noteId: string,
    plaintext: string,
    options?: { title?: string; tags?: string[] }
  ): Promise<PluginNote> {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("会话已锁定，请先输入主密码解锁");
    }
    const payload = await encryptText(plaintext, password);
    const encryptedMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId,
      payload,
      plainLength: plaintext.length,
    });
    return this.withSelfUpdate(noteId, async () => {
      return this.context.notes.update(noteId, {
        ...(options?.title !== undefined ? { title: options.title } : {}),
        ...(options?.tags !== undefined ? { tags: options.tags } : {}),
        contentMarkdown: encryptedMarkdown,
      });
    });
  }

  async createEncryptedNote(input: {
    notebookId: string;
    title: string;
    plaintext: string;
    tags?: string[];
  }): Promise<PluginNote> {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("会话已锁定，请先输入主密码解锁");
    }
    // 先创建一个占位密文笔记拿到 noteId，再写入携带正确 noteId 的最终密文（全程不落盘明文）
    const payload = await encryptText(input.plaintext, password);
    const initialMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId: "pending",
      payload,
      plainLength: input.plaintext.length,
    });
    const created = await this.context.notes.create({
      notebookId: input.notebookId,
      title: input.title || "未命名加密笔记",
      contentMarkdown: initialMarkdown,
      tags: input.tags ?? [],
    });
    const finalMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId: created.id,
      payload,
      plainLength: input.plaintext.length,
    });
    return this.withSelfUpdate(created.id, async () => {
      return this.context.notes.update(created.id, {
        contentMarkdown: finalMarkdown,
      });
    });
  }

  async decryptNoteContent(note: Pick<PluginNote, "contentMarkdown">): Promise<string> {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("会话已锁定，请先输入主密码解锁");
    }
    const payload = parseVaultPayload(note.contentMarkdown);
    if (!payload) {
      throw new Error("该笔记未包含有效的加密数据");
    }
    return decryptText(payload, password);
  }

  async decryptNotePermanently(noteId: string): Promise<PluginNote> {
    const note = await this.context.notes.get(noteId);
    const plaintext = await this.decryptNoteContent(note);
    return this.withSelfUpdate(note.id, async () => {
      return this.context.notes.update(note.id, {
        contentMarkdown: plaintext,
      });
    });
  }

  // ===== 批量加解密 =====

  private async runBatchEncrypt(notes: readonly PluginNote[]): Promise<BatchResult> {
    const result: BatchResult = {
      processed: 0,
      skippedEncrypted: 0,
      skippedPlain: 0,
      skippedSpecial: 0,
      failed: 0,
    };
    for (const note of notes) {
      if (note.kind !== "text") {
        result.skippedSpecial += 1;
        continue;
      }
      if (isEncryptedMarkdown(note.contentMarkdown)) {
        result.skippedEncrypted += 1;
        continue;
      }
      try {
        await this.encryptNote(note.id, note.contentMarkdown);
        result.processed += 1;
      } catch {
        result.failed += 1;
      }
    }
    this.emitChange();
    return result;
  }

  private async runBatchDecrypt(notes: readonly PluginNote[]): Promise<BatchResult> {
    const result: BatchResult = {
      processed: 0,
      skippedEncrypted: 0,
      skippedPlain: 0,
      skippedSpecial: 0,
      failed: 0,
    };
    for (const note of notes) {
      if (!isEncryptedMarkdown(note.contentMarkdown)) {
        result.skippedPlain += 1;
        continue;
      }
      try {
        await this.decryptNotePermanently(note.id);
        result.processed += 1;
      } catch {
        result.failed += 1;
      }
    }
    this.emitChange();
    return result;
  }

  async batchEncryptNotebook(notebookId: string): Promise<BatchResult> {
    const [notebooks, settings, allNotes] = await Promise.all([
      this.context.notebooks.list(),
      this.getSettings(),
      this.fetchAllNotesWithContent(),
    ]);
    const targetIds = this.expandProtectedNotebookIds(
      [notebookId],
      notebooks,
      settings.includeSubNotebooks
    );
    const targetNotes = allNotes.filter((note) => targetIds.has(note.notebookId));
    return this.runBatchEncrypt(targetNotes);
  }

  async batchDecryptNotebook(notebookId: string): Promise<BatchResult> {
    const [notebooks, settings, allNotes] = await Promise.all([
      this.context.notebooks.list(),
      this.getSettings(),
      this.fetchAllNotesWithContent(),
    ]);
    const targetIds = this.expandProtectedNotebookIds(
      [notebookId],
      notebooks,
      settings.includeSubNotebooks
    );
    const targetNotes = allNotes.filter((note) => targetIds.has(note.notebookId));
    return this.runBatchDecrypt(targetNotes);
  }

  async batchEncryptTag(tagName: string): Promise<BatchResult> {
    const allNotes = await this.fetchAllNotesWithContent();
    const targetNotes = allNotes.filter((note) => note.tags.includes(tagName));
    return this.runBatchEncrypt(targetNotes);
  }

  async batchDecryptTag(tagName: string): Promise<BatchResult> {
    const allNotes = await this.fetchAllNotesWithContent();
    const targetNotes = allNotes.filter((note) => note.tags.includes(tagName));
    return this.runBatchDecrypt(targetNotes);
  }

  async encryptAllProtectedUnencrypted(): Promise<BatchResult> {
    const overview = await this.scanOverview();
    return this.runBatchEncrypt(overview.protectedUnencryptedNotes);
  }

  // ===== 修改主密码（自动重加密全部已加密笔记） =====

  async changeMasterPassword(
    oldPassword: string,
    newPassword: string
  ): Promise<{ reencrypted: number; failed: number }> {
    if (newPassword.length < 4) {
      throw new Error("新主密码长度至少需要 4 位");
    }
    const verifier = await this.context.secrets.get(MASTER_VERIFIER_SECRET_KEY);
    if (!verifier) {
      throw new Error("尚未设置主密码");
    }
    const valid = await verifyMasterPassword(verifier, oldPassword);
    if (!valid) {
      throw new Error("当前主密码不正确");
    }

    const allNotes = await this.fetchAllNotesWithContent();
    const prepared: Array<{ noteId: string; nextMarkdown: string }> = [];
    let failed = 0;

    // 第一阶段：在内存中完成全部解密与新密文生成，避免部分写入导致密码不一致
    for (const note of allNotes) {
      const payload = parseVaultPayload(note.contentMarkdown);
      if (!payload) continue;
      try {
        const plaintext = await decryptText(payload, oldPassword);
        const nextPayload = await encryptText(plaintext, newPassword);
        const nextMarkdown = formatEncryptedMarkdown({
          pluginId: this.context.pluginId,
          noteId: note.id,
          payload: nextPayload,
          plainLength: plaintext.length,
        });
        prepared.push({ noteId: note.id, nextMarkdown });
      } catch {
        failed += 1;
      }
    }

    if (failed > 0) {
      throw new Error(
        `有 ${failed} 篇加密笔记无法用当前主密码解密，已中止修改（未改动任何笔记和主密码）`
      );
    }

    // 第二阶段：写回重加密后的笔记
    let reencrypted = 0;
    for (const item of prepared) {
      await this.withSelfUpdate(item.noteId, async () => {
        await this.context.notes.update(item.noteId, {
          contentMarkdown: item.nextMarkdown,
        });
      });
      reencrypted += 1;
    }

    const nextVerifier = await createMasterVerifier(newPassword);
    await this.context.secrets.set(MASTER_VERIFIER_SECRET_KEY, nextVerifier);
    await this.setSessionPassword(newPassword);
    return { reencrypted, failed };
  }
}
