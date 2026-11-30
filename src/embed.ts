import { renderSafeMarkdownHtml } from "./markdown-preview";
import type { PluginContext, PluginEmbedInstance } from "./plugin-types";
import { el } from "./ui-helpers";
import { VAULT_EMBED_TYPE, type VaultEmbedData } from "./vault-format";
import type { VaultService } from "./vault-service";

export const VAULT_EDITOR_PANEL_ID = "vault-editor" as const;

const extractNoteId = (embed: PluginEmbedInstance): string => {
  if (embed.data && typeof embed.data === "object" && !Array.isArray(embed.data)) {
    const noteId = (embed.data as Partial<VaultEmbedData>).noteId;
    if (typeof noteId === "string" && noteId && noteId !== "pending") {
      return noteId;
    }
  }
  if (embed.resourceId && embed.resourceId !== "pending") {
    return embed.resourceId;
  }
  return "";
};

const extractMetaText = (embed: PluginEmbedInstance): string => {
  if (embed.data && typeof embed.data === "object" && !Array.isArray(embed.data)) {
    const data = embed.data as Partial<VaultEmbedData>;
    const parts: string[] = ["AES-256-GCM"];
    if (typeof data.length === "number") {
      parts.push(`原文约 ${data.length} 字`);
    }
    if (typeof data.encryptedAt === "string") {
      const date = new Date(data.encryptedAt);
      if (!Number.isNaN(date.getTime())) {
        parts.push(`加密于 ${date.toLocaleString("zh-CN")}`);
      }
    }
    return parts.join(" · ");
  }
  return "AES-256-GCM 本地加密";
};

export const registerVaultLockEmbed = (
  context: PluginContext,
  vault: VaultService
): (() => void) => {
  return context.editor.embeds.register({
    type: VAULT_EMBED_TYPE,
    mount(container, embed) {
      let disposed = false;
      let showingPreview = false;
      let previewPlaintext: string | null = null;
      let errorText: string | null = null;
      let busy = false;

      const resolveNoteId = async (): Promise<string> => {
        const direct = extractNoteId(embed);
        if (direct) return direct;
        const activeDoc = await context.editor.getDocument();
        return activeDoc?.noteId ?? "";
      };

      const render = () => {
        if (disposed) return;
        container.replaceChildren();

        const unlocked = vault.isUnlocked();
        if (!unlocked) {
          showingPreview = false;
          previewPlaintext = null;
        }

        const card = el("div", "ee-vault-embed-card");

        // 头部信息
        const header = el("div", "ee-vault-embed-header");
        const badge = el(
          "div",
          "ee-vault-embed-title",
          unlocked ? "🔓 已加密笔记（会话已解锁）" : "🔒 此笔记已加密"
        );
        const meta = el("div", "ee-vault-embed-meta", extractMetaText(embed));
        header.append(badge, meta);
        card.append(header);

        if (errorText) {
          card.append(el("div", "ee-vault-error", errorText));
        }

        if (!unlocked) {
          // 未解锁：提供内联密码输入 + 快速解锁
          const form = el("form", "ee-vault-embed-form");
          const input = el("input", "ee-vault-input");
          input.type = "password";
          input.placeholder = "输入全局主密码解锁…";
          input.disabled = busy;

          const openEditorBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "解锁并编辑");
          openEditorBtn.type = "submit";
          openEditorBtn.disabled = busy;

          const previewBtn = el("button", "ee-vault-btn", "解锁并原地预览");
          previewBtn.type = "button";
          previewBtn.disabled = busy;

          const doUnlock = async (mode: "editor" | "preview") => {
            errorText = null;
            const pwd = input.value;
            if (!pwd) {
              errorText = "请输入主密码";
              render();
              return;
            }
            busy = true;
            render();
            try {
              const hasMaster = await vault.hasMasterPassword();
              if (!hasMaster) {
                errorText = "尚未设置主密码，请先打开「笔记加密中心」设置主密码";
                return;
              }
              const ok = await vault.unlock(pwd);
              if (!ok) {
                errorText = "主密码不正确，请重试";
                return;
              }
              const noteId = await resolveNoteId();
              if (!noteId) {
                errorText = "无法定位当前笔记 ID";
                return;
              }
              if (mode === "editor") {
                await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
                  state: { mode: "edit", noteId },
                });
              } else {
                const note = await context.notes.get(noteId);
                previewPlaintext = await vault.decryptNoteContent(note);
                showingPreview = true;
              }
            } catch (err) {
              errorText = err instanceof Error ? err.message : String(err);
            } finally {
              busy = false;
              render();
            }
          };

          form.addEventListener("submit", (e) => {
            e.preventDefault();
            void doUnlock("editor");
          });
          previewBtn.addEventListener("click", () => {
            void doUnlock("preview");
          });

          form.append(input, openEditorBtn, previewBtn);
          card.append(form);
        } else {
          // 已解锁：快捷操作栏
          const actions = el("div", "ee-vault-embed-actions");

          const editBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "打开全屏安全编辑器");
          editBtn.type = "button";
          editBtn.disabled = busy;
          editBtn.addEventListener("click", async () => {
            const noteId = await resolveNoteId();
            if (!noteId) {
              context.ui.showNotice("无法定位当前笔记 ID");
              return;
            }
            await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
              state: { mode: "edit", noteId },
            });
          });

          const togglePreviewBtn = el(
            "button",
            "ee-vault-btn",
            showingPreview ? "隐藏预览" : "原地预览明文"
          );
          togglePreviewBtn.type = "button";
          togglePreviewBtn.disabled = busy;
          togglePreviewBtn.addEventListener("click", async () => {
            errorText = null;
            if (showingPreview) {
              showingPreview = false;
              previewPlaintext = null;
              render();
              return;
            }
            busy = true;
            render();
            try {
              const noteId = await resolveNoteId();
              if (!noteId) throw new Error("无法定位当前笔记 ID");
              const note = await context.notes.get(noteId);
              previewPlaintext = await vault.decryptNoteContent(note);
              showingPreview = true;
            } catch (err) {
              errorText = err instanceof Error ? err.message : String(err);
            } finally {
              busy = false;
              render();
            }
          });

          const decryptPermBtn = el("button", "ee-vault-btn ee-vault-btn-danger", "永久解密还原");
          decryptPermBtn.type = "button";
          decryptPermBtn.disabled = busy;
          decryptPermBtn.addEventListener("click", async () => {
            const confirmed = globalThis.confirm?.(
              "确定要永久解密该笔记吗？解密后正文将以明文形式保存在本地并参与云端同步。"
            );
            if (confirmed === false) return;
            errorText = null;
            busy = true;
            render();
            try {
              const noteId = await resolveNoteId();
              if (!noteId) throw new Error("无法定位当前笔记 ID");
              await vault.decryptNotePermanently(noteId);
              context.ui.showNotice("笔记已永久解密为明文");
            } catch (err) {
              errorText = err instanceof Error ? err.message : String(err);
              render();
            } finally {
              busy = false;
            }
          });

          const lockBtn = el("button", "ee-vault-btn ee-vault-btn-ghost", "立即锁定");
          lockBtn.type = "button";
          lockBtn.addEventListener("click", () => {
            vault.lock();
            context.ui.showNotice("已锁定加密会话");
          });

          actions.append(editBtn, togglePreviewBtn, decryptPermBtn, lockBtn);
          card.append(actions);

          if (showingPreview && previewPlaintext !== null) {
            const previewWrap = el("div", "ee-vault-embed-preview");
            const notice = el(
              "div",
              "ee-vault-embed-preview-bar",
              "只读内存预览（明文未落盘；如需修改请点击上方「打开全屏安全编辑器」）"
            );
            const body = el("div", "ee-vault-markdown");
            body.innerHTML = renderSafeMarkdownHtml(previewPlaintext);
            previewWrap.append(notice, body);
            card.append(previewWrap);
          }
        }

        container.append(card);
      };

      const unsubscribe = vault.subscribe(() => {
        render();
      });
      render();

      return () => {
        disposed = true;
        previewPlaintext = null;
        unsubscribe();
        container.replaceChildren();
      };
    },
  });
};
