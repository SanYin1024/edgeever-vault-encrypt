import { VAULT_EDITOR_PANEL_ID } from "../embed";
import type { PluginContext } from "../plugin-types";
import {
  el,
  flattenNotebooks,
  formatBatchResult,
  formatRemainingTime,
  renderPasswordGate,
} from "../ui-helpers";
import type { VaultOverview, VaultService } from "../vault-service";

export const VAULT_MANAGER_PANEL_ID = "vault-manager" as const;

type ManagerTab = "overview" | "notebooks" | "tags" | "security";

export const registerVaultManagerPanel = (
  context: PluginContext,
  vault: VaultService
): (() => void) => {
  return context.ui.panels.register({
    id: VAULT_MANAGER_PANEL_ID,
    title: "笔记加密中心",
    purpose: "dashboard",
    presentation: "dialog",
    mount(container, { shell, state }) {
      let disposed = false;
      let activeTab: ManagerTab = "overview";
      let searchQuery = "";
      let overview: VaultOverview | null = null;
      let busy = false;
      let tickTimer: ReturnType<typeof setInterval> | null = null;

      if (state && typeof state === "object" && !Array.isArray(state)) {
        const initialTab = (state as Record<string, unknown>).tab;
        if (
          initialTab === "overview" ||
          initialTab === "notebooks" ||
          initialTab === "tags" ||
          initialTab === "security"
        ) {
          activeTab = initialTab;
        }
      }

      const syncShell = () => {
        if (disposed) return;
        const unlocked = vault.isUnlocked();
        shell.set({
          header: {
            title: "笔记加密保险箱",
            description: unlocked
              ? `会话已解锁 · ${formatRemainingTime(vault.getRemainingSeconds())}`
              : "支持单篇笔记、指定分类（笔记本）与标签的 AES-256-GCM 端到端加密",
            actions: unlocked
              ? [
                  {
                    id: "new-encrypted",
                    label: "新建加密笔记",
                    variant: "primary",
                    disabled: busy,
                  },
                  {
                    id: "refresh",
                    label: "刷新",
                    variant: "default",
                    disabled: busy,
                  },
                  {
                    id: "lock",
                    label: "立即锁定",
                    variant: "ghost",
                    disabled: busy,
                  },
                ]
              : [],
          },
          toolbar: unlocked
            ? [
                {
                  type: "tabs",
                  key: "tab",
                  value: activeTab,
                  options: [
                    { value: "overview", label: "总览" },
                    { value: "notebooks", label: "分类（笔记本）" },
                    { value: "tags", label: "标签" },
                    { value: "security", label: "主密码与已加密" },
                  ],
                },
                ...(activeTab !== "overview"
                  ? [
                      {
                        type: "search" as const,
                        key: "search",
                        placeholder: "筛选名称或标题…",
                        value: searchQuery,
                      },
                    ]
                  : []),
              ]
            : [],
          onAction(actionId) {
            if (actionId === "refresh") {
              void loadData();
            } else if (actionId === "lock") {
              vault.lock();
              context.ui.showNotice("已锁定加密会话");
            } else if (actionId === "new-encrypted") {
              void context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
                state: { mode: "create" },
              });
            }
          },
          onChange(key, value) {
            if (
              key === "tab" &&
              (value === "overview" || value === "notebooks" || value === "tags" || value === "security")
            ) {
              activeTab = value;
              searchQuery = "";
              syncShell();
              renderBody();
            } else if (key === "search") {
              searchQuery = value;
              renderBody();
            }
          },
        });
      };

      const runTask = async (task: () => Promise<void>) => {
        if (busy) return;
        busy = true;
        syncShell();
        renderBody();
        try {
          await task();
        } catch (err) {
          context.ui.showNotice(err instanceof Error ? err.message : String(err));
        } finally {
          busy = false;
          await loadData();
        }
      };

      const renderOverviewTab = (data: VaultOverview): HTMLElement => {
        const wrap = el("div", "ee-vault-section");

        // 统计卡片
        const stats = el("div", "ee-vault-stats-grid");
        const statItems = [
          { label: "已加密笔记", value: String(data.encryptedNotes.length) },
          { label: "受保护分类（笔记本）", value: String(data.rules.notebookIds.length) },
          { label: "受保护标签", value: String(data.rules.tags.length) },
          { label: "待加密受保护笔记", value: String(data.protectedUnencryptedNotes.length) },
        ];
        for (const item of statItems) {
          const card = el("div", "ee-vault-stat-card");
          card.append(el("div", "ee-vault-stat-value", item.value), el("div", "ee-vault-stat-label", item.label));
          stats.append(card);
        }
        wrap.append(stats);

        // 待加密提醒条
        if (data.protectedUnencryptedNotes.length > 0) {
          const banner = el("div", "ee-vault-banner ee-vault-banner-warn");
          const text = el(
            "div",
            "ee-vault-banner-text",
            `检测到受保护的分类或标签下有 ${data.protectedUnencryptedNotes.length} 篇普通笔记尚未加密。`
          );
          const encryptAllBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "一键加密全部待保护笔记");
          encryptAllBtn.type = "button";
          encryptAllBtn.disabled = busy;
          encryptAllBtn.addEventListener("click", () => {
            void runTask(async () => {
              const res = await vault.encryptAllProtectedUnencrypted();
              context.ui.showNotice(formatBatchResult("已加密", res));
            });
          });
          banner.append(text, encryptAllBtn);
          wrap.append(banner);
        } else {
          const banner = el("div", "ee-vault-banner ee-vault-banner-ok");
          banner.textContent = "所有受保护分类与标签下的普通笔记均已处于加密状态。";
          wrap.append(banner);
        }

        if (data.protectedSpecialCount > 0) {
          wrap.append(
            el(
              "p",
              "ee-vault-hint",
              `说明：受保护范围内包含 ${data.protectedSpecialCount} 篇特殊笔记（图表/表格/海报/信息图等），受宿主 API 限制已自动跳过。`
            )
          );
        }

        // 快捷提示
        const tips = el("div", "ee-vault-card");
        tips.append(
          el("h4", "ee-vault-card-title", "使用说明"),
          el(
            "p",
            "ee-vault-hint",
            "1. 在「分类（笔记本）」或「标签」页勾选自动保护规则，或直接点击右侧按钮对某个分类/标签一键批量加密与解密。"
          ),
          el(
            "p",
            "ee-vault-hint",
            "2. 打开任意加密笔记时，编辑器中会显示锁屏卡片；点击「打开全屏安全编辑器」可在内存中安全编辑，明文永不落盘。"
          ),
          el(
            "p",
            "ee-vault-hint",
            "3. 敏感笔记建议直接点击右上角「新建加密笔记」，避免初始明文残留在历史版本中。"
          )
        );
        wrap.append(tips);
        return wrap;
      };

      const renderNotebooksTab = (data: VaultOverview): HTMLElement => {
        const wrap = el("div", "ee-vault-section");
        const flattened = flattenNotebooks(data.notebooks);
        const q = searchQuery.trim().toLowerCase();
        const filtered = q
          ? flattened.filter((item) => item.notebook.name.toLowerCase().includes(q))
          : flattened;

        if (filtered.length === 0) {
          wrap.append(el("div", "ee-vault-empty", "没有匹配的笔记本"));
          return wrap;
        }

        const list = el("div", "ee-vault-list");
        const protectedSet = new Set(data.rules.notebookIds);

        for (const item of filtered) {
          const nb = item.notebook;
          const isProtected = protectedSet.has(nb.id);
          const row = el("div", "ee-vault-list-row");

          const left = el("label", "ee-vault-check-label");
          left.style.paddingLeft = `${item.depth * 18}px`;

          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.checked = isProtected;
          checkbox.disabled = busy;
          checkbox.addEventListener("change", () => {
            void runTask(async () => {
              const enabled = await vault.toggleNotebookProtection(nb.id);
              context.ui.showNotice(
                enabled ? `已开启笔记本「${nb.name}」的加密保护` : `已取消笔记本「${nb.name}」的加密保护`
              );
            });
          });

          const nameSpan = el("span", "ee-vault-row-name", nb.name);
          const countBadge = el("span", "ee-vault-badge", `${nb.memoCount} 篇`);
          left.append(checkbox, nameSpan, countBadge);
          if (isProtected) {
            left.append(el("span", "ee-vault-badge ee-vault-badge-accent", "已保护"));
          }

          const right = el("div", "ee-vault-row-actions");
          const encBtn = el("button", "ee-vault-btn ee-vault-btn-sm ee-vault-btn-primary", "加密全部");
          encBtn.type = "button";
          encBtn.disabled = busy;
          encBtn.addEventListener("click", () => {
            void runTask(async () => {
              const res = await vault.batchEncryptNotebook(nb.id);
              context.ui.showNotice(`笔记本「${nb.name}」：${formatBatchResult("已加密", res)}`);
            });
          });

          const decBtn = el("button", "ee-vault-btn ee-vault-btn-sm", "解密全部");
          decBtn.type = "button";
          decBtn.disabled = busy;
          decBtn.addEventListener("click", () => {
            const ok = globalThis.confirm?.(
              `确定要永久解密笔记本「${nb.name}」下的全部加密笔记吗？`
            );
            if (ok === false) return;
            void runTask(async () => {
              const res = await vault.batchDecryptNotebook(nb.id);
              context.ui.showNotice(`笔记本「${nb.name}」：${formatBatchResult("已解密", res)}`);
            });
          });

          right.append(encBtn, decBtn);
          row.append(left, right);
          list.append(row);
        }

        wrap.append(list);
        return wrap;
      };

      const renderTagsTab = (data: VaultOverview): HTMLElement => {
        const wrap = el("div", "ee-vault-section");
        const q = searchQuery.trim().toLowerCase();
        const filtered = data.tags
          .filter((t) => (!q ? true : t.name.toLowerCase().includes(q)))
          .sort((a, b) => b.noteCount - a.noteCount || a.name.localeCompare(b.name, "zh-CN"));

        if (filtered.length === 0) {
          wrap.append(el("div", "ee-vault-empty", "当前工作区暂无匹配的标签"));
          return wrap;
        }

        const list = el("div", "ee-vault-list");
        const protectedSet = new Set(data.rules.tags);

        for (const tag of filtered) {
          const isProtected = protectedSet.has(tag.name);
          const row = el("div", "ee-vault-list-row");

          const left = el("label", "ee-vault-check-label");
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.checked = isProtected;
          checkbox.disabled = busy;
          checkbox.addEventListener("change", () => {
            void runTask(async () => {
              const enabled = await vault.toggleTagProtection(tag.name);
              context.ui.showNotice(
                enabled ? `已开启标签 #${tag.name} 的加密保护` : `已取消标签 #${tag.name} 的加密保护`
              );
            });
          });

          const nameSpan = el("span", "ee-vault-row-name", `#${tag.name}`);
          const countBadge = el("span", "ee-vault-badge", `${tag.noteCount} 篇`);
          left.append(checkbox, nameSpan, countBadge);
          if (isProtected) {
            left.append(el("span", "ee-vault-badge ee-vault-badge-accent", "已保护"));
          }

          const right = el("div", "ee-vault-row-actions");
          const encBtn = el("button", "ee-vault-btn ee-vault-btn-sm ee-vault-btn-primary", "加密全部");
          encBtn.type = "button";
          encBtn.disabled = busy;
          encBtn.addEventListener("click", () => {
            void runTask(async () => {
              const res = await vault.batchEncryptTag(tag.name);
              context.ui.showNotice(`标签 #${tag.name}：${formatBatchResult("已加密", res)}`);
            });
          });

          const decBtn = el("button", "ee-vault-btn ee-vault-btn-sm", "解密全部");
          decBtn.type = "button";
          decBtn.disabled = busy;
          decBtn.addEventListener("click", () => {
            const ok = globalThis.confirm?.(`确定要永久解密标签 #${tag.name} 下的全部加密笔记吗？`);
            if (ok === false) return;
            void runTask(async () => {
              const res = await vault.batchDecryptTag(tag.name);
              context.ui.showNotice(`标签 #${tag.name}：${formatBatchResult("已解密", res)}`);
            });
          });

          right.append(encBtn, decBtn);
          row.append(left, right);
          list.append(row);
        }

        wrap.append(list);
        return wrap;
      };

      const renderSecurityTab = (data: VaultOverview): HTMLElement => {
        const wrap = el("div", "ee-vault-section");

        // 修改主密码卡片
        const pwdCard = el("div", "ee-vault-card");
        pwdCard.append(
          el("h4", "ee-vault-card-title", "修改全局主密码"),
          el(
            "p",
            "ee-vault-hint",
            "修改主密码时会自动使用新密码重新加密工作区中的全部已加密笔记，全过程采用两阶段校验确保安全。"
          )
        );

        const form = el("form", "ee-vault-inline-form");
        const oldInput = el("input", "ee-vault-input");
        oldInput.type = "password";
        oldInput.placeholder = "当前主密码";

        const newInput = el("input", "ee-vault-input");
        newInput.type = "password";
        newInput.placeholder = "新主密码（至少 4 位）";

        const confirmInput = el("input", "ee-vault-input");
        confirmInput.type = "password";
        confirmInput.placeholder = "确认新主密码";

        const submitBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "更新主密码并重加密");
        submitBtn.type = "submit";
        submitBtn.disabled = busy;

        form.addEventListener("submit", (e) => {
          e.preventDefault();
          if (!oldInput.value || !newInput.value) {
            context.ui.showNotice("请完整填写当前密码和新密码");
            return;
          }
          if (newInput.value !== confirmInput.value) {
            context.ui.showNotice("两次输入的新密码不一致");
            return;
          }
          void runTask(async () => {
            const res = await vault.changeMasterPassword(oldInput.value, newInput.value);
            oldInput.value = "";
            newInput.value = "";
            confirmInput.value = "";
            context.ui.showNotice(`主密码已更新，成功重加密 ${res.reencrypted} 篇笔记`);
          });
        });

        form.append(oldInput, newInput, confirmInput, submitBtn);
        pwdCard.append(form);
        wrap.append(pwdCard);

        // 已加密笔记列表
        const listCard = el("div", "ee-vault-card");
        listCard.append(el("h4", "ee-vault-card-title", `已加密笔记列表（${data.encryptedNotes.length} 篇）`));

        const q = searchQuery.trim().toLowerCase();
        const filteredNotes = data.encryptedNotes.filter((n) => {
          if (!q) return true;
          const title = (n.title || "未命名笔记").toLowerCase();
          return title.includes(q) || n.tags.some((t) => t.toLowerCase().includes(q));
        });

        if (filteredNotes.length === 0) {
          listCard.append(el("div", "ee-vault-empty", "暂无已加密笔记"));
        } else {
          const list = el("div", "ee-vault-list");
          for (const note of filteredNotes) {
            const row = el("div", "ee-vault-list-row");
            const left = el("div", "ee-vault-note-info");
            left.append(el("div", "ee-vault-row-name", `🔒 ${note.title || "未命名笔记"}`));
            const metaText = [
              note.tags.length > 0 ? note.tags.map((t) => `#${t}`).join(" ") : "无标签",
              `更新于 ${new Date(note.updatedAt).toLocaleString("zh-CN")}`,
            ].join(" · ");
            left.append(el("div", "ee-vault-row-sub", metaText));

            const right = el("div", "ee-vault-row-actions");
            const openSecureBtn = el("button", "ee-vault-btn ee-vault-btn-sm ee-vault-btn-primary", "安全编辑");
            openSecureBtn.type = "button";
            openSecureBtn.addEventListener("click", () => {
              void context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
                state: { mode: "edit", noteId: note.id },
              });
            });

            const locateBtn = el("button", "ee-vault-btn ee-vault-btn-sm", "定位笔记");
            locateBtn.type = "button";
            locateBtn.addEventListener("click", () => {
              void context.ui.openNote(note.id);
            });

            right.append(openSecureBtn, locateBtn);
            row.append(left, right);
            list.append(row);
          }
          listCard.append(list);
        }

        wrap.append(listCard);
        return wrap;
      };

      const renderBody = () => {
        if (disposed) return;
        if (!vault.isUnlocked()) {
          void renderPasswordGate(container, vault, {
            title: "解锁笔记加密中心",
            subtitle: "输入全局主密码以管理受保护的分类、标签及已加密笔记",
            onUnlocked: () => loadData(),
          });
          return;
        }
        if (!overview) {
          container.replaceChildren(el("div", "ee-vault-loading", "正在扫描工作区笔记…"));
          return;
        }
        container.replaceChildren();
        if (activeTab === "overview") {
          container.append(renderOverviewTab(overview));
        } else if (activeTab === "notebooks") {
          container.append(renderNotebooksTab(overview));
        } else if (activeTab === "tags") {
          container.append(renderTagsTab(overview));
        } else {
          container.append(renderSecurityTab(overview));
        }
      };

      const loadData = async () => {
        if (disposed) return;
        syncShell();
        if (!vault.isUnlocked()) {
          overview = null;
          renderBody();
          return;
        }
        renderBody();
        try {
          overview = await vault.scanOverview();
          renderBody();
          syncShell();
        } catch (err) {
          container.replaceChildren(
            el("div", "ee-vault-error", err instanceof Error ? err.message : String(err))
          );
        }
      };

      const unsubscribe = vault.subscribe(() => {
        if (!disposed) {
          void loadData();
        }
      });

      // 每 10 秒刷新一次顶部剩余锁定倒计时
      tickTimer = setInterval(() => {
        if (!disposed && vault.isUnlocked()) {
          syncShell();
        }
      }, 10_000);

      void loadData();

      return () => {
        disposed = true;
        if (tickTimer) {
          clearInterval(tickTimer);
          tickTimer = null;
        }
        unsubscribe();
        container.replaceChildren();
      };
    },
  });
};
