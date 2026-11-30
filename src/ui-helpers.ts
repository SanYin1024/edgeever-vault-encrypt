import type { PluginNotebook } from "./plugin-types";
import type { BatchResult, VaultService } from "./vault-service";

export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export interface FlattenedNotebook {
  notebook: PluginNotebook;
  depth: number;
}

export const flattenNotebooks = (notebooks: readonly PluginNotebook[]): FlattenedNotebook[] => {
  const byParent = new Map<string | null, PluginNotebook[]>();
  const idSet = new Set(notebooks.map((nb) => nb.id));

  for (const nb of notebooks) {
    const parentKey = nb.parentId && idSet.has(nb.parentId) ? nb.parentId : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(nb);
    byParent.set(parentKey, list);
  }

  const result: FlattenedNotebook[] = [];
  const visit = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    children.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    for (const child of children) {
      result.push({ notebook: child, depth });
      visit(child.id, depth + 1);
    }
  };
  visit(null, 0);
  return result;
};

export const formatBatchResult = (actionLabel: string, result: BatchResult): string => {
  const parts: string[] = [`${actionLabel} ${result.processed} 篇`];
  if (result.skippedEncrypted > 0) parts.push(`已加密跳过 ${result.skippedEncrypted} 篇`);
  if (result.skippedPlain > 0) parts.push(`未加密跳过 ${result.skippedPlain} 篇`);
  if (result.skippedSpecial > 0) parts.push(`特殊笔记跳过 ${result.skippedSpecial} 篇`);
  if (result.failed > 0) parts.push(`失败 ${result.failed} 篇`);
  return parts.join("，");
};

export const formatRemainingTime = (seconds: number): string => {
  if (seconds <= 0) return "已锁定";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs} 秒后自动锁定`;
  return `${mins} 分 ${secs.toString().padStart(2, "0")} 秒后自动锁定`;
};

/**
 * 渲染主密码初始化或解锁表单
 */
export const renderPasswordGate = async (
  container: HTMLElement,
  vault: VaultService,
  options: {
    title: string;
    subtitle: string;
    onUnlocked: () => void | Promise<void>;
  }
): Promise<void> => {
  container.replaceChildren();
  const hasMaster = await vault.hasMasterPassword();

  const card = el("div", "ee-vault-gate");
  const icon = el("div", "ee-vault-gate-icon", "🔒");
  const title = el("h3", "ee-vault-gate-title", hasMaster ? options.title : "首次使用：设置全局主密码");
  const subtitle = el(
    "p",
    "ee-vault-gate-desc",
    hasMaster
      ? options.subtitle
      : "所有加密笔记、受保护分类和标签均使用此主密码加密。密码不会明文保存，请务必牢记。"
  );

  const form = el("form", "ee-vault-gate-form");
  const passInput = el("input", "ee-vault-input");
  passInput.type = "password";
  passInput.autocomplete = hasMaster ? "current-password" : "new-password";
  passInput.placeholder = hasMaster ? "请输入主密码" : "设置主密码（至少 4 位）";
  form.append(passInput);

  let confirmInput: HTMLInputElement | null = null;
  if (!hasMaster) {
    confirmInput = el("input", "ee-vault-input");
    confirmInput.type = "password";
    confirmInput.autocomplete = "new-password";
    confirmInput.placeholder = "请再次输入主密码确认";
    form.append(confirmInput);
  }

  const errorBox = el("div", "ee-vault-error");
  errorBox.hidden = true;

  const submitBtn = el("button", "ee-vault-btn ee-vault-btn-primary", hasMaster ? "解锁会话" : "设置主密码并解锁");
  submitBtn.type = "submit";
  form.append(errorBox, submitBtn);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const pwd = passInput.value;
    if (!pwd) {
      errorBox.textContent = "请输入主密码";
      errorBox.hidden = false;
      return;
    }
    if (!hasMaster && confirmInput && pwd !== confirmInput.value) {
      errorBox.textContent = "两次输入的密码不一致";
      errorBox.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = hasMaster ? "正在验证…" : "正在生成密钥…";
    try {
      if (hasMaster) {
        const ok = await vault.unlock(pwd);
        if (!ok) {
          errorBox.textContent = "主密码不正确，请重试";
          errorBox.hidden = false;
          submitBtn.disabled = false;
          submitBtn.textContent = "解锁会话";
          passInput.select();
          return;
        }
      } else {
        await vault.setupMasterPassword(pwd);
      }
      await options.onUnlocked();
    } catch (error) {
      errorBox.textContent = error instanceof Error ? error.message : String(error);
      errorBox.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = hasMaster ? "解锁会话" : "设置主密码并解锁";
    }
  });

  card.append(icon, title, subtitle, form);
  container.append(card);
  setTimeout(() => passInput.focus(), 30);
};
