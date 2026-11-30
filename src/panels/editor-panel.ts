import { VAULT_EDITOR_PANEL_ID } from "../embed";
import { renderSafeMarkdownHtml } from "../markdown-preview";
import type { PluginContext, PluginNote, PluginNotebook } from "../plugin-types";
import { el, flattenNotebooks, renderPasswordGate } from "../ui-helpers";
import { isEncryptedMarkdown } from "../vault-format";
import type { VaultService } from "../vault-service";

interface EditorPanelState {
  mode?: "edit" | "create";
  noteId?: string;
  notebookId?: string;
}

type ViewMode = "edit" | "split" | "preview";

const parsePanelState = (raw: unknown): EditorPanelState => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  return {
    mode: obj.mode === "create" ? "create" : "edit",
    noteId: typeof obj.noteId === "string" ? obj.noteId : undefined,
    notebookId: typeof obj.notebookId === "string" ? obj.notebookId : undefined,
  };
};

export const registerVaultEditorPanel = (
  context: PluginContext,
  vault: VaultService
): (() => void) => {
  let hasUnsaved = false;

  return context.ui.panels.register({
    id: VAULT_EDITOR_PANEL_ID,
    title: "安全加密编辑器",
    purpose: "workflow",
    presentation: "fullscreen",
    beforeClose() {
      if (!hasUnsaved) return true;
      return {
        title: "存在未保存的加密修改",
        message: "关闭安全编辑器将丢弃尚未加密保存的内容，确定要关闭吗？",
        confirmLabel: "丢弃并关闭",
      };
    },
    mount(container, { shell, requestClose, state }) {
      const parsed = parsePanelState(state);
      let disposed = false;
      let mode: "edit" | "create" = parsed.mode ?? "edit";
      let noteId = parsed.noteId ?? "";
      let currentNote: PluginNote | null = null;
      let notebooks: PluginNotebook[] = [];
      let selectedNotebookId = parsed.notebookId ?? "";
      let titleValue = "";
      let tagsInputValue = "";
      let plaintext = "";
      let savedSnapshot = "";
      let viewMode: ViewMode = "split";
      let saving = false;

      hasUnsaved = false;

      const updateDirty = () => {
        const snapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
        hasUnsaved = snapshot !== savedSnapshot;
      };

      const syncShell = () => {
        if (disposed) return;
        const unlocked = vault.isUnlocked();
        if (!unlocked) {
          shell.set({
            header: {
              title: "安全加密编辑器",
              description: "输入全局主密码解锁后，可在内存中安全阅读和编辑加密笔记（明文不落盘）",
              actions: [],
            },
            toolbar: [],
          });
          return;
        }

        const headerTitle =
          mode === "create"
            ? "新建加密笔记"
            : titleValue.trim() || currentNote?.title || "安全加密编辑器";

        const actions = [
          {
            id: "save",
            label: saving ? "加密保存中…" : hasUnsaved ? "保存加密 *" : "保存加密",
            variant: "primary" as const,
            disabled: saving,
          },
          ...(mode === "edit" && currentNote
            ? [
                {
                  id: "decrypt-permanent",
                  label: "永久解密还原",
                  variant: "default" as const,
                  disabled: saving,
                },
              ]
            : []),
          {
            id: "lock",
            label: "立即锁定",
            variant: "ghost" as const,
            disabled: saving,
          },
        ];

        shell.set({
          header: {
            title: headerTitle,
            description: "端到端 AES-256-GCM 加密 · 编辑过程明文仅保留在内存，保存时直接加密写入",
            actions,
          },
          toolbar: [
            {
              type: "tabs",
              key: "viewMode",
              value: viewMode,
              options: [
                { value: "edit", label: "仅编辑" },
                { value: "split", label: "分屏预览" },
                { value: "preview", label: "仅预览" },
              ],
            },
          ],
          onAction(actionId) {
            if (actionId === "save") {
              void handleSave();
            } else if (actionId === "decrypt-permanent") {
              void handlePermanentDecrypt();
            } else if (actionId === "lock") {
              hasUnsaved = false;
              plaintext = "";
              vault.lock();
              context.ui.showNotice("已锁定加密会话并清空内存明文");
            }
          },
          onChange(key, value) {
            if (key === "viewMode" && (value === "edit" || value === "split" || value === "preview")) {
              viewMode = value;
              renderEditorBody();
              syncShell();
            }
          },
        });
      };

      const parseTags = (raw: string): string[] =>
        Array.from(
          new Set(
            raw
              .split(/[,，\s]+/)
              .map((s) => s.trim().replace(/^#/, ""))
              .filter(Boolean)
          )
        );

      const handleSave = async () => {
        if (saving) return;
        if (!vault.isUnlocked()) {
          context.ui.showNotice("会话已锁定，请先重新解锁");
          return;
        }
        saving = true;
        syncShell();
        try {
          const tags = parseTags(tagsInputValue);
          if (mode === "create") {
            if (!selectedNotebookId) {
              throw new Error("请先选择保存的目标笔记本");
            }
            const created = await vault.createEncryptedNote({
              notebookId: selectedNotebookId,
              title: titleValue.trim() || "未命名加密笔记",
              plaintext,
              tags,
            });
            currentNote = created;
            noteId = created.id;
            mode = "edit";
            titleValue = created.title ?? "";
            tagsInputValue = created.tags.join(", ");
            savedSnapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
            hasUnsaved = false;
            context.ui.showNotice("加密笔记已创建并保存（全程未落盘明文）");
            renderEditorBody();
          } else if (currentNote) {
            const updated = await vault.saveEncryptedNoteContent(currentNote.id, plaintext, {
              title: titleValue.trim() || undefined,
              tags,
            });
            currentNote = updated;
            savedSnapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
            hasUnsaved = false;
            context.ui.showNotice("已加密保存");
          }
        } catch (err) {
          context.ui.showNotice(err instanceof Error ? err.message : String(err));
        } finally {
          saving = false;
          syncShell();
        }
      };

      const handlePermanentDecrypt = async () => {
        if (!currentNote || saving) return;
        const confirmed = globalThis.confirm?.(
          "确定要永久解密并还原为普通笔记吗？还原后明文将保存到本地并参与同步。"
        );
        if (confirmed === false) return;
        saving = true;
        syncShell();
        try {
          // 如果用户在安全编辑器里做了修改，先写回修改后的明文
          await context.notes.update(currentNote.id, {
            title: titleValue.trim() || undefined,
            tags: parseTags(tagsInputValue),
            contentMarkdown: plaintext,
          });
          hasUnsaved = false;
          context.ui.showNotice("笔记已永久解密还原为普通笔记");
          await requestClose();
        } catch (err) {
          context.ui.showNotice(err instanceof Error ? err.message : String(err));
        } finally {
          saving = false;
          syncShell();
        }
      };

      const renderEditorBody = () => {
        if (disposed) return;
        container.replaceChildren();

        const root = el("div", "ee-vault-editor-root");

        // 元信息栏（标题、笔记本选择、标签）
        const metaRow = el("div", "ee-vault-editor-meta");

        const titleInput = el("input", "ee-vault-input ee-vault-title-input");
        titleInput.type = "text";
        titleInput.placeholder = "笔记标题";
        titleInput.value = titleValue;
        titleInput.addEventListener("input", () => {
          titleValue = titleInput.value;
          updateDirty();
          syncShell();
        });
        metaRow.append(titleInput);

        if (mode === "create") {
          const nbSelect = el("select", "ee-vault-select");
          const flattened = flattenNotebooks(notebooks);
          for (const item of flattened) {
            const opt = document.createElement("option");
            opt.value = item.notebook.id;
            const prefix = item.depth > 0 ? `${"　".repeat(item.depth)}└ ` : "";
            opt.textContent = `${prefix}${item.notebook.name}`;
            if (item.notebook.id === selectedNotebookId) opt.selected = true;
            nbSelect.append(opt);
          }
          nbSelect.addEventListener("change", () => {
            selectedNotebookId = nbSelect.value;
          });
          metaRow.append(nbSelect);
        }

        const tagsInput = el("input", "ee-vault-input ee-vault-tags-input");
        tagsInput.type = "text";
        tagsInput.placeholder = "标签（逗号或空格分隔）";
        tagsInput.value = tagsInputValue;
        tagsInput.addEventListener("input", () => {
          tagsInputValue = tagsInput.value;
          updateDirty();
          syncShell();
        });
        metaRow.append(tagsInput);

        root.append(metaRow);

        // 主编辑 / 预览区
        const workspace = el("div", `ee-vault-editor-workspace mode-${viewMode}`);
        let previewPane: HTMLDivElement | null = null;

        if (viewMode !== "preview") {
          const editorWrap = el("div", "ee-vault-editor-pane");
          const textarea = el("textarea", "ee-vault-textarea");
          textarea.placeholder = "在此编写 Markdown 内容（支持 Cmd/Ctrl + S 直接加密保存）…";
          textarea.value = plaintext;

          textarea.addEventListener("input", () => {
            plaintext = textarea.value;
            updateDirty();
            if (previewPane) {
              previewPane.innerHTML = renderSafeMarkdownHtml(plaintext);
            }
            statBar.textContent = `字符数：${plaintext.length} · 快捷键：Cmd/Ctrl + S 保存加密`;
            syncShell();
          });

          textarea.addEventListener("keydown", (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void handleSave();
              return;
            }
            if (event.key === "Tab") {
              event.preventDefault();
              const start = textarea.selectionStart;
              const end = textarea.selectionEnd;
              textarea.setRangeText("  ", start, end, "end");
              plaintext = textarea.value;
              updateDirty();
              if (previewPane) {
                previewPane.innerHTML = renderSafeMarkdownHtml(plaintext);
              }
            }
          });

          editorWrap.append(textarea);
          workspace.append(editorWrap);
        }

        if (viewMode !== "edit") {
          const previewWrap = el("div", "ee-vault-preview-pane");
          previewPane = el("div", "ee-vault-markdown");
          previewPane.innerHTML = renderSafeMarkdownHtml(plaintext);
          previewWrap.append(previewPane);
          workspace.append(previewWrap);
        }

        const statBar = el(
          "div",
          "ee-vault-editor-status",
          `字符数：${plaintext.length} · 快捷键：Cmd/Ctrl + S 保存加密`
        );

        root.append(workspace, statBar);
        container.append(root);
      };

      const loadAndRender = async () => {
        if (disposed) return;
        syncShell();

        if (!vault.isUnlocked()) {
          await renderPasswordGate(container, vault, {
            title: "解锁安全编辑器",
            subtitle: "输入全局主密码后解密当前笔记并在内存中安全编辑",
            onUnlocked: () => loadAndRender(),
          });
          return;
        }

        container.replaceChildren(el("div", "ee-vault-loading", "正在解密加载笔记…"));

        try {
          if (mode === "create") {
            notebooks = await context.notebooks.list();
            if (!selectedNotebookId && notebooks.length > 0) {
              selectedNotebookId = notebooks[0].id;
            }
            titleValue = "";
            tagsInputValue = "";
            plaintext = "";
            savedSnapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
            hasUnsaved = false;
            renderEditorBody();
            syncShell();
            return;
          }

          if (!noteId) {
            const active = await context.editor.getDocument();
            noteId = active?.noteId ?? "";
          }
          if (!noteId) {
            container.replaceChildren(
              el("div", "ee-vault-empty", "未指定要打开的加密笔记，请先在编辑器打开一篇加密笔记或从加密中心选择。")
            );
            return;
          }

          const note = await context.notes.get(noteId);
          currentNote = note;
          titleValue = note.title ?? "";
          tagsInputValue = note.tags.join(", ");

          if (isEncryptedMarkdown(note.contentMarkdown)) {
            plaintext = await vault.decryptNoteContent(note);
          } else {
            plaintext = note.contentMarkdown;
          }

          savedSnapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
          hasUnsaved = false;
          renderEditorBody();
          syncShell();
        } catch (err) {
          container.replaceChildren(
            el("div", "ee-vault-error", err instanceof Error ? err.message : String(err))
          );
        }
      };

      const unsubscribe = vault.subscribe(() => {
        if (!vault.isUnlocked() && !disposed) {
          plaintext = "";
          hasUnsaved = false;
          void loadAndRender();
        }
      });

      void loadAndRender();

      return () => {
        disposed = true;
        plaintext = "";
        hasUnsaved = false;
        unsubscribe();
        container.replaceChildren();
      };
    },
  });
};
