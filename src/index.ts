import { registerVaultLockEmbed, VAULT_EDITOR_PANEL_ID } from "./embed";
import { registerVaultEditorPanel } from "./panels/editor-panel";
import { registerVaultManagerPanel, VAULT_MANAGER_PANEL_ID } from "./panels/manager-panel";
import type { EdgeEverPlugin, PluginContext, PluginNote } from "./plugin-types";
import { formatBatchResult } from "./ui-helpers";
import { isEncryptedMarkdown } from "./vault-format";
import { VaultService } from "./vault-service";

const plugin: EdgeEverPlugin = {
  activate(context: PluginContext) {
    const vault = new VaultService(context);
    const disposers: Array<() => void> = [];
    const notifiedAt = new Map<string, number>();

    // 1. 注册自定义锁屏卡片 Embed 与两个面板
    disposers.push(registerVaultLockEmbed(context, vault));
    disposers.push(registerVaultEditorPanel(context, vault));
    disposers.push(registerVaultManagerPanel(context, vault));

    // 2. 注册全局与快捷命令
    disposers.push(
      context.commands.register({
        id: "open-vault-manager",
        title: "打开笔记加密中心",
        listed: true,
        menu: true,
        async run() {
          await context.ui.panels.open(VAULT_MANAGER_PANEL_ID, {
            state: { tab: "overview" },
          });
        },
      })
    );

    disposers.push(
      context.commands.register({
        id: "encrypt-current-note",
        title: "加密当前笔记",
        listed: true,
        menu: true,
        async run() {
          const activeDoc = await context.editor.getDocument();
          if (!activeDoc) {
            context.ui.showNotice("请先打开一篇需要加密的笔记");
            return;
          }
          if (isEncryptedMarkdown(activeDoc.contentMarkdown)) {
            context.ui.showNotice("当前笔记已经处于加密状态");
            return;
          }
          if (!vault.isUnlocked()) {
            context.ui.showNotice("请先在笔记加密中心输入主密码解锁会话");
            await context.ui.panels.open(VAULT_MANAGER_PANEL_ID, {
              state: { tab: "overview" },
            });
            return;
          }
          try {
            await vault.encryptNote(activeDoc.noteId, activeDoc.contentMarkdown);
            context.ui.showNotice("当前笔记已加密保护");
          } catch (err) {
            context.ui.showNotice(err instanceof Error ? err.message : String(err));
          }
        },
      })
    );

    disposers.push(
      context.commands.register({
        id: "open-secure-editor",
        title: "在安全编辑器中打开当前笔记",
        listed: true,
        menu: true,
        async run() {
          const activeDoc = await context.editor.getDocument();
          if (!activeDoc) {
            context.ui.showNotice("请先打开一篇加密笔记");
            return;
          }
          await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
            state: { mode: "edit", noteId: activeDoc.noteId },
          });
        },
      })
    );

    disposers.push(
      context.commands.register({
        id: "new-encrypted-note",
        title: "新建加密笔记（明文不落盘）",
        listed: true,
        menu: true,
        async run() {
          await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
            state: { mode: "create" },
          });
        },
      })
    );

    disposers.push(
      context.commands.register({
        id: "encrypt-protected-notes",
        title: "一键加密受保护分类与标签的笔记",
        listed: true,
        menu: true,
        async run() {
          if (!vault.isUnlocked()) {
            context.ui.showNotice("请先输入主密码解锁会话");
            await context.ui.panels.open(VAULT_MANAGER_PANEL_ID, {
              state: { tab: "overview" },
            });
            return;
          }
          try {
            const res = await vault.encryptAllProtectedUnencrypted();
            if (res.processed === 0 && res.failed === 0) {
              context.ui.showNotice("受保护分类与标签下没有待加密的新笔记");
            } else {
              context.ui.showNotice(formatBatchResult("批量加密完成：", res));
            }
          } catch (err) {
            context.ui.showNotice(err instanceof Error ? err.message : String(err));
          }
        },
      })
    );

    disposers.push(
      context.commands.register({
        id: "lock-vault-session",
        title: "立即锁定加密会话",
        listed: false,
        menu: true,
        run() {
          vault.lock();
          context.ui.showNotice("加密会话已锁定，内存密钥已清除");
        },
      })
    );

    // 3. 监听受保护分类/标签下出现未加密笔记，温和提醒
    const checkProtectedNoteNotice = async (note: PluginNote) => {
      if (!note || note.kind !== "text") return;
      if (vault.isSelfUpdating(note.id)) return;
      if (isEncryptedMarkdown(note.contentMarkdown)) return;

      const lastNotified = notifiedAt.get(note.id) ?? 0;
      if (Date.now() - lastNotified < 30_000) return;

      const settings = await vault.getSettings();
      if (!settings.autoNotifyUnencrypted) return;

      const rules = await vault.getRules();
      if (rules.notebookIds.length === 0 && rules.tags.length === 0) return;

      const notebooks = await context.notebooks.list();
      const expandedNotebookIds = vault.expandProtectedNotebookIds(
        rules.notebookIds,
        notebooks,
        settings.includeSubNotebooks
      );
      const protectedTags = new Set(rules.tags);

      if (vault.isNoteMatchedByRules(note, expandedNotebookIds, protectedTags)) {
        notifiedAt.set(note.id, Date.now());
        context.ui.showNotice(
          `笔记「${note.title || "未命名"}」位于受保护的分类或标签下，可在加密中心或命令面板一键加密。`
        );
      }
    };

    disposers.push(
      context.events.on("note.created", ({ note }) => {
        void checkProtectedNoteNotice(note);
      })
    );

    disposers.push(
      context.events.on("note.updated", ({ note }) => {
        void checkProtectedNoteNotice(note);
      })
    );

    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // 忽略单个清理错误
        }
      }
      vault.dispose();
    };
  },
};

export default plugin;
