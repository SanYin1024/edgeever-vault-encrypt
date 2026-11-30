// src/markdown-preview.ts
var escapeHtml = (input) => input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
var sanitizeUrl = (url) => {
  const trimmed = url.trim();
  if (/^(https?:|mailto:|#)/i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return "#";
};
var renderInline = (raw) => {
  const codeSpans = [];
  let text = raw.replace(/`([^`]+)`/g, (_m, code) => {
    const idx = codeSpans.push(`<code>${escapeHtml(code)}</code>`) - 1;
    return `\0CODE${idx}\0`;
  });
  text = escapeHtml(text);
  text = text.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_m, label, href) => `<a href="${sanitizeUrl(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
  );
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  return text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeSpans[Number(idx)] ?? "");
};
var renderSafeMarkdownHtml = (markdown) => {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let inCodeBlock = false;
  let codeLines = [];
  let listTag = null;
  let paragraphLines = [];
  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    html.push(`<p>${paragraphLines.map(renderInline).join("<br>")}</p>`);
    paragraphLines = [];
  };
  const closeList = () => {
    if (!listTag) return;
    html.push(`</${listTag}>`);
    listTag = null;
  };
  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      flushParagraph();
      closeList();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        inCodeBlock = false;
        codeLines = [];
      }
      continue;
    }
    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }
    if (line.trim() === "") {
      flushParagraph();
      closeList();
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      flushParagraph();
      closeList();
      const level = headingMatch[1].length;
      html.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`);
      continue;
    }
    if (/^(\*\s*\*\s*\*|-{3,}|_{3,})\s*$/.test(line.trim())) {
      flushParagraph();
      closeList();
      html.push("<hr>");
      continue;
    }
    const quoteMatch = /^>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      flushParagraph();
      closeList();
      html.push(`<blockquote>${renderInline(quoteMatch[1])}</blockquote>`);
      continue;
    }
    const ulMatch = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (ulMatch) {
      flushParagraph();
      if (listTag !== "ul") {
        closeList();
        listTag = "ul";
        html.push("<ul>");
      }
      const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(ulMatch[1]);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === "x";
        html.push(
          `<li class="ee-vault-task"><input type="checkbox" disabled ${checked ? "checked" : ""}> ${renderInline(taskMatch[2])}</li>`
        );
      } else {
        html.push(`<li>${renderInline(ulMatch[1])}</li>`);
      }
      continue;
    }
    const olMatch = /^\s*\d+\.\s+(.*)$/.exec(line);
    if (olMatch) {
      flushParagraph();
      if (listTag !== "ol") {
        closeList();
        listTag = "ol";
        html.push("<ol>");
      }
      html.push(`<li>${renderInline(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    paragraphLines.push(line);
  }
  if (inCodeBlock) {
    html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  flushParagraph();
  closeList();
  return html.join("\n") || '<p class="ee-vault-muted">\uFF08\u7A7A\u767D\u5185\u5BB9\uFF09</p>';
};

// src/ui-helpers.ts
var el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== void 0) node.textContent = text;
  return node;
};
var flattenNotebooks = (notebooks) => {
  const byParent = /* @__PURE__ */ new Map();
  const idSet = new Set(notebooks.map((nb) => nb.id));
  for (const nb of notebooks) {
    const parentKey = nb.parentId && idSet.has(nb.parentId) ? nb.parentId : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(nb);
    byParent.set(parentKey, list);
  }
  const result = [];
  const visit = (parentId, depth) => {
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
var formatBatchResult = (actionLabel, result) => {
  const parts = [`${actionLabel} ${result.processed} \u7BC7`];
  if (result.skippedEncrypted > 0) parts.push(`\u5DF2\u52A0\u5BC6\u8DF3\u8FC7 ${result.skippedEncrypted} \u7BC7`);
  if (result.skippedPlain > 0) parts.push(`\u672A\u52A0\u5BC6\u8DF3\u8FC7 ${result.skippedPlain} \u7BC7`);
  if (result.skippedSpecial > 0) parts.push(`\u7279\u6B8A\u7B14\u8BB0\u8DF3\u8FC7 ${result.skippedSpecial} \u7BC7`);
  if (result.failed > 0) parts.push(`\u5931\u8D25 ${result.failed} \u7BC7`);
  return parts.join("\uFF0C");
};
var formatRemainingTime = (seconds) => {
  if (seconds <= 0) return "\u5DF2\u9501\u5B9A";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs} \u79D2\u540E\u81EA\u52A8\u9501\u5B9A`;
  return `${mins} \u5206 ${secs.toString().padStart(2, "0")} \u79D2\u540E\u81EA\u52A8\u9501\u5B9A`;
};
var renderPasswordGate = async (container, vault, options) => {
  container.replaceChildren();
  const hasMaster = await vault.hasMasterPassword();
  const card = el("div", "ee-vault-gate");
  const icon = el("div", "ee-vault-gate-icon", "\u{1F512}");
  const title = el("h3", "ee-vault-gate-title", hasMaster ? options.title : "\u9996\u6B21\u4F7F\u7528\uFF1A\u8BBE\u7F6E\u5168\u5C40\u4E3B\u5BC6\u7801");
  const subtitle = el(
    "p",
    "ee-vault-gate-desc",
    hasMaster ? options.subtitle : "\u6240\u6709\u52A0\u5BC6\u7B14\u8BB0\u3001\u53D7\u4FDD\u62A4\u5206\u7C7B\u548C\u6807\u7B7E\u5747\u4F7F\u7528\u6B64\u4E3B\u5BC6\u7801\u52A0\u5BC6\u3002\u5BC6\u7801\u4E0D\u4F1A\u660E\u6587\u4FDD\u5B58\uFF0C\u8BF7\u52A1\u5FC5\u7262\u8BB0\u3002"
  );
  const form = el("form", "ee-vault-gate-form");
  const passInput = el("input", "ee-vault-input");
  passInput.type = "password";
  passInput.autocomplete = hasMaster ? "current-password" : "new-password";
  passInput.placeholder = hasMaster ? "\u8BF7\u8F93\u5165\u4E3B\u5BC6\u7801" : "\u8BBE\u7F6E\u4E3B\u5BC6\u7801\uFF08\u81F3\u5C11 4 \u4F4D\uFF09";
  form.append(passInput);
  let confirmInput = null;
  if (!hasMaster) {
    confirmInput = el("input", "ee-vault-input");
    confirmInput.type = "password";
    confirmInput.autocomplete = "new-password";
    confirmInput.placeholder = "\u8BF7\u518D\u6B21\u8F93\u5165\u4E3B\u5BC6\u7801\u786E\u8BA4";
    form.append(confirmInput);
  }
  const errorBox = el("div", "ee-vault-error");
  errorBox.hidden = true;
  const submitBtn = el("button", "ee-vault-btn ee-vault-btn-primary", hasMaster ? "\u89E3\u9501\u4F1A\u8BDD" : "\u8BBE\u7F6E\u4E3B\u5BC6\u7801\u5E76\u89E3\u9501");
  submitBtn.type = "submit";
  form.append(errorBox, submitBtn);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const pwd = passInput.value;
    if (!pwd) {
      errorBox.textContent = "\u8BF7\u8F93\u5165\u4E3B\u5BC6\u7801";
      errorBox.hidden = false;
      return;
    }
    if (!hasMaster && confirmInput && pwd !== confirmInput.value) {
      errorBox.textContent = "\u4E24\u6B21\u8F93\u5165\u7684\u5BC6\u7801\u4E0D\u4E00\u81F4";
      errorBox.hidden = false;
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = hasMaster ? "\u6B63\u5728\u9A8C\u8BC1\u2026" : "\u6B63\u5728\u751F\u6210\u5BC6\u94A5\u2026";
    try {
      if (hasMaster) {
        const ok = await vault.unlock(pwd);
        if (!ok) {
          errorBox.textContent = "\u4E3B\u5BC6\u7801\u4E0D\u6B63\u786E\uFF0C\u8BF7\u91CD\u8BD5";
          errorBox.hidden = false;
          submitBtn.disabled = false;
          submitBtn.textContent = "\u89E3\u9501\u4F1A\u8BDD";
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
      submitBtn.textContent = hasMaster ? "\u89E3\u9501\u4F1A\u8BDD" : "\u8BBE\u7F6E\u4E3B\u5BC6\u7801\u5E76\u89E3\u9501";
    }
  });
  card.append(icon, title, subtitle, form);
  container.append(card);
  setTimeout(() => passInput.focus(), 30);
};

// src/vault-format.ts
var VAULT_PLUGIN_ID = "com.edgeever.vault-encrypt";
var VAULT_EMBED_TYPE = "vault-lock";
var VAULT_CIPHER_LANG = "edgeever-vault";
var VAULT_FENCE_REGEX = /```edgeever-vault[ \t]*\r?\n([^\r\n]+)\r?\n```/;
var isValidCipherPayload = (value) => {
  if (!value || typeof value !== "object") return false;
  const obj = value;
  return obj.v === 1 && obj.alg === "AES-256-GCM" && obj.kdf === "PBKDF2-SHA256" && typeof obj.iter === "number" && typeof obj.salt === "string" && obj.salt.length > 0 && typeof obj.iv === "string" && obj.iv.length > 0 && typeof obj.ct === "string" && obj.ct.length > 0;
};
var parseVaultPayload = (markdown) => {
  if (!markdown) return null;
  const match = VAULT_FENCE_REGEX.exec(markdown);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1].trim());
    return isValidCipherPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
var isEncryptedMarkdown = (markdown) => {
  return parseVaultPayload(markdown) !== null;
};
var generateEmbedId = () => {
  if (globalThis.crypto?.randomUUID) {
    return `vault_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `vault_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};
var formatEncryptedMarkdown = (options) => {
  const pluginId = options.pluginId || VAULT_PLUGIN_ID;
  const encryptedAt = options.encryptedAt || (/* @__PURE__ */ new Date()).toISOString();
  const embedData = {
    v: 1,
    noteId: options.noteId,
    encryptedAt,
    length: options.plainLength
  };
  const embedAttrs = {
    id: generateEmbedId(),
    pluginId,
    type: VAULT_EMBED_TYPE,
    resourceId: options.noteId,
    previewResourceId: "",
    title: "\u{1F512} \u5DF2\u52A0\u5BC6\u7B14\u8BB0\uFF08\u7531\u7B14\u8BB0\u52A0\u5BC6\u4FDD\u9669\u7BB1\u4FDD\u62A4\uFF09",
    dataJson: JSON.stringify(embedData)
  };
  return [
    "```edgeever-plugin-embed",
    JSON.stringify(embedAttrs),
    "```",
    "",
    `\`\`\`${VAULT_CIPHER_LANG}`,
    JSON.stringify(options.payload),
    "```",
    ""
  ].join("\n");
};

// src/embed.ts
var VAULT_EDITOR_PANEL_ID = "vault-editor";
var extractNoteId = (embed) => {
  if (embed.data && typeof embed.data === "object" && !Array.isArray(embed.data)) {
    const noteId = embed.data.noteId;
    if (typeof noteId === "string" && noteId && noteId !== "pending") {
      return noteId;
    }
  }
  if (embed.resourceId && embed.resourceId !== "pending") {
    return embed.resourceId;
  }
  return "";
};
var extractMetaText = (embed) => {
  if (embed.data && typeof embed.data === "object" && !Array.isArray(embed.data)) {
    const data = embed.data;
    const parts = ["AES-256-GCM"];
    if (typeof data.length === "number") {
      parts.push(`\u539F\u6587\u7EA6 ${data.length} \u5B57`);
    }
    if (typeof data.encryptedAt === "string") {
      const date = new Date(data.encryptedAt);
      if (!Number.isNaN(date.getTime())) {
        parts.push(`\u52A0\u5BC6\u4E8E ${date.toLocaleString("zh-CN")}`);
      }
    }
    return parts.join(" \xB7 ");
  }
  return "AES-256-GCM \u672C\u5730\u52A0\u5BC6";
};
var registerVaultLockEmbed = (context, vault) => {
  return context.editor.embeds.register({
    type: VAULT_EMBED_TYPE,
    mount(container, embed) {
      let disposed = false;
      let showingPreview = false;
      let previewPlaintext = null;
      let errorText = null;
      let busy = false;
      const resolveNoteId = async () => {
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
        const header = el("div", "ee-vault-embed-header");
        const badge = el(
          "div",
          "ee-vault-embed-title",
          unlocked ? "\u{1F513} \u5DF2\u52A0\u5BC6\u7B14\u8BB0\uFF08\u4F1A\u8BDD\u5DF2\u89E3\u9501\uFF09" : "\u{1F512} \u6B64\u7B14\u8BB0\u5DF2\u52A0\u5BC6"
        );
        const meta = el("div", "ee-vault-embed-meta", extractMetaText(embed));
        header.append(badge, meta);
        card.append(header);
        if (errorText) {
          card.append(el("div", "ee-vault-error", errorText));
        }
        if (!unlocked) {
          const form = el("form", "ee-vault-embed-form");
          const input = el("input", "ee-vault-input");
          input.type = "password";
          input.placeholder = "\u8F93\u5165\u5168\u5C40\u4E3B\u5BC6\u7801\u89E3\u9501\u2026";
          input.disabled = busy;
          const openEditorBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "\u89E3\u9501\u5E76\u7F16\u8F91");
          openEditorBtn.type = "submit";
          openEditorBtn.disabled = busy;
          const previewBtn = el("button", "ee-vault-btn", "\u89E3\u9501\u5E76\u539F\u5730\u9884\u89C8");
          previewBtn.type = "button";
          previewBtn.disabled = busy;
          const doUnlock = async (mode) => {
            errorText = null;
            const pwd = input.value;
            if (!pwd) {
              errorText = "\u8BF7\u8F93\u5165\u4E3B\u5BC6\u7801";
              render();
              return;
            }
            busy = true;
            render();
            try {
              const hasMaster = await vault.hasMasterPassword();
              if (!hasMaster) {
                errorText = "\u5C1A\u672A\u8BBE\u7F6E\u4E3B\u5BC6\u7801\uFF0C\u8BF7\u5148\u6253\u5F00\u300C\u7B14\u8BB0\u52A0\u5BC6\u4E2D\u5FC3\u300D\u8BBE\u7F6E\u4E3B\u5BC6\u7801";
                return;
              }
              const ok = await vault.unlock(pwd);
              if (!ok) {
                errorText = "\u4E3B\u5BC6\u7801\u4E0D\u6B63\u786E\uFF0C\u8BF7\u91CD\u8BD5";
                return;
              }
              const noteId = await resolveNoteId();
              if (!noteId) {
                errorText = "\u65E0\u6CD5\u5B9A\u4F4D\u5F53\u524D\u7B14\u8BB0 ID";
                return;
              }
              if (mode === "editor") {
                await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
                  state: { mode: "edit", noteId }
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
          const actions = el("div", "ee-vault-embed-actions");
          const editBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "\u6253\u5F00\u5168\u5C4F\u5B89\u5168\u7F16\u8F91\u5668");
          editBtn.type = "button";
          editBtn.disabled = busy;
          editBtn.addEventListener("click", async () => {
            const noteId = await resolveNoteId();
            if (!noteId) {
              context.ui.showNotice("\u65E0\u6CD5\u5B9A\u4F4D\u5F53\u524D\u7B14\u8BB0 ID");
              return;
            }
            await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
              state: { mode: "edit", noteId }
            });
          });
          const togglePreviewBtn = el(
            "button",
            "ee-vault-btn",
            showingPreview ? "\u9690\u85CF\u9884\u89C8" : "\u539F\u5730\u9884\u89C8\u660E\u6587"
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
              if (!noteId) throw new Error("\u65E0\u6CD5\u5B9A\u4F4D\u5F53\u524D\u7B14\u8BB0 ID");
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
          const decryptPermBtn = el("button", "ee-vault-btn ee-vault-btn-danger", "\u6C38\u4E45\u89E3\u5BC6\u8FD8\u539F");
          decryptPermBtn.type = "button";
          decryptPermBtn.disabled = busy;
          decryptPermBtn.addEventListener("click", async () => {
            const confirmed = globalThis.confirm?.(
              "\u786E\u5B9A\u8981\u6C38\u4E45\u89E3\u5BC6\u8BE5\u7B14\u8BB0\u5417\uFF1F\u89E3\u5BC6\u540E\u6B63\u6587\u5C06\u4EE5\u660E\u6587\u5F62\u5F0F\u4FDD\u5B58\u5728\u672C\u5730\u5E76\u53C2\u4E0E\u4E91\u7AEF\u540C\u6B65\u3002"
            );
            if (confirmed === false) return;
            errorText = null;
            busy = true;
            render();
            try {
              const noteId = await resolveNoteId();
              if (!noteId) throw new Error("\u65E0\u6CD5\u5B9A\u4F4D\u5F53\u524D\u7B14\u8BB0 ID");
              await vault.decryptNotePermanently(noteId);
              context.ui.showNotice("\u7B14\u8BB0\u5DF2\u6C38\u4E45\u89E3\u5BC6\u4E3A\u660E\u6587");
            } catch (err) {
              errorText = err instanceof Error ? err.message : String(err);
              render();
            } finally {
              busy = false;
            }
          });
          const lockBtn = el("button", "ee-vault-btn ee-vault-btn-ghost", "\u7ACB\u5373\u9501\u5B9A");
          lockBtn.type = "button";
          lockBtn.addEventListener("click", () => {
            vault.lock();
            context.ui.showNotice("\u5DF2\u9501\u5B9A\u52A0\u5BC6\u4F1A\u8BDD");
          });
          actions.append(editBtn, togglePreviewBtn, decryptPermBtn, lockBtn);
          card.append(actions);
          if (showingPreview && previewPlaintext !== null) {
            const previewWrap = el("div", "ee-vault-embed-preview");
            const notice = el(
              "div",
              "ee-vault-embed-preview-bar",
              "\u53EA\u8BFB\u5185\u5B58\u9884\u89C8\uFF08\u660E\u6587\u672A\u843D\u76D8\uFF1B\u5982\u9700\u4FEE\u6539\u8BF7\u70B9\u51FB\u4E0A\u65B9\u300C\u6253\u5F00\u5168\u5C4F\u5B89\u5168\u7F16\u8F91\u5668\u300D\uFF09"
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
    }
  });
};

// src/panels/editor-panel.ts
var parsePanelState = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw;
  return {
    mode: obj.mode === "create" ? "create" : "edit",
    noteId: typeof obj.noteId === "string" ? obj.noteId : void 0,
    notebookId: typeof obj.notebookId === "string" ? obj.notebookId : void 0
  };
};
var registerVaultEditorPanel = (context, vault) => {
  let hasUnsaved = false;
  return context.ui.panels.register({
    id: VAULT_EDITOR_PANEL_ID,
    title: "\u5B89\u5168\u52A0\u5BC6\u7F16\u8F91\u5668",
    purpose: "workflow",
    presentation: "fullscreen",
    beforeClose() {
      if (!hasUnsaved) return true;
      return {
        title: "\u5B58\u5728\u672A\u4FDD\u5B58\u7684\u52A0\u5BC6\u4FEE\u6539",
        message: "\u5173\u95ED\u5B89\u5168\u7F16\u8F91\u5668\u5C06\u4E22\u5F03\u5C1A\u672A\u52A0\u5BC6\u4FDD\u5B58\u7684\u5185\u5BB9\uFF0C\u786E\u5B9A\u8981\u5173\u95ED\u5417\uFF1F",
        confirmLabel: "\u4E22\u5F03\u5E76\u5173\u95ED"
      };
    },
    mount(container, { shell, requestClose, state }) {
      const parsed = parsePanelState(state);
      let disposed = false;
      let mode = parsed.mode ?? "edit";
      let noteId = parsed.noteId ?? "";
      let currentNote = null;
      let notebooks = [];
      let selectedNotebookId = parsed.notebookId ?? "";
      let titleValue = "";
      let tagsInputValue = "";
      let plaintext = "";
      let savedSnapshot = "";
      let viewMode = "split";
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
              title: "\u5B89\u5168\u52A0\u5BC6\u7F16\u8F91\u5668",
              description: "\u8F93\u5165\u5168\u5C40\u4E3B\u5BC6\u7801\u89E3\u9501\u540E\uFF0C\u53EF\u5728\u5185\u5B58\u4E2D\u5B89\u5168\u9605\u8BFB\u548C\u7F16\u8F91\u52A0\u5BC6\u7B14\u8BB0\uFF08\u660E\u6587\u4E0D\u843D\u76D8\uFF09",
              actions: []
            },
            toolbar: []
          });
          return;
        }
        const headerTitle = mode === "create" ? "\u65B0\u5EFA\u52A0\u5BC6\u7B14\u8BB0" : titleValue.trim() || currentNote?.title || "\u5B89\u5168\u52A0\u5BC6\u7F16\u8F91\u5668";
        const actions = [
          {
            id: "save",
            label: saving ? "\u52A0\u5BC6\u4FDD\u5B58\u4E2D\u2026" : hasUnsaved ? "\u4FDD\u5B58\u52A0\u5BC6 *" : "\u4FDD\u5B58\u52A0\u5BC6",
            variant: "primary",
            disabled: saving
          },
          ...mode === "edit" && currentNote ? [
            {
              id: "decrypt-permanent",
              label: "\u6C38\u4E45\u89E3\u5BC6\u8FD8\u539F",
              variant: "default",
              disabled: saving
            }
          ] : [],
          {
            id: "lock",
            label: "\u7ACB\u5373\u9501\u5B9A",
            variant: "ghost",
            disabled: saving
          }
        ];
        shell.set({
          header: {
            title: headerTitle,
            description: "\u7AEF\u5230\u7AEF AES-256-GCM \u52A0\u5BC6 \xB7 \u7F16\u8F91\u8FC7\u7A0B\u660E\u6587\u4EC5\u4FDD\u7559\u5728\u5185\u5B58\uFF0C\u4FDD\u5B58\u65F6\u76F4\u63A5\u52A0\u5BC6\u5199\u5165",
            actions
          },
          toolbar: [
            {
              type: "tabs",
              key: "viewMode",
              value: viewMode,
              options: [
                { value: "edit", label: "\u4EC5\u7F16\u8F91" },
                { value: "split", label: "\u5206\u5C4F\u9884\u89C8" },
                { value: "preview", label: "\u4EC5\u9884\u89C8" }
              ]
            }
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
              context.ui.showNotice("\u5DF2\u9501\u5B9A\u52A0\u5BC6\u4F1A\u8BDD\u5E76\u6E05\u7A7A\u5185\u5B58\u660E\u6587");
            }
          },
          onChange(key, value) {
            if (key === "viewMode" && (value === "edit" || value === "split" || value === "preview")) {
              viewMode = value;
              renderEditorBody();
              syncShell();
            }
          }
        });
      };
      const parseTags = (raw) => Array.from(
        new Set(
          raw.split(/[,，\s]+/).map((s) => s.trim().replace(/^#/, "")).filter(Boolean)
        )
      );
      const handleSave = async () => {
        if (saving) return;
        if (!vault.isUnlocked()) {
          context.ui.showNotice("\u4F1A\u8BDD\u5DF2\u9501\u5B9A\uFF0C\u8BF7\u5148\u91CD\u65B0\u89E3\u9501");
          return;
        }
        saving = true;
        syncShell();
        try {
          const tags = parseTags(tagsInputValue);
          if (mode === "create") {
            if (!selectedNotebookId) {
              throw new Error("\u8BF7\u5148\u9009\u62E9\u4FDD\u5B58\u7684\u76EE\u6807\u7B14\u8BB0\u672C");
            }
            const created = await vault.createEncryptedNote({
              notebookId: selectedNotebookId,
              title: titleValue.trim() || "\u672A\u547D\u540D\u52A0\u5BC6\u7B14\u8BB0",
              plaintext,
              tags
            });
            currentNote = created;
            noteId = created.id;
            mode = "edit";
            titleValue = created.title ?? "";
            tagsInputValue = created.tags.join(", ");
            savedSnapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
            hasUnsaved = false;
            context.ui.showNotice("\u52A0\u5BC6\u7B14\u8BB0\u5DF2\u521B\u5EFA\u5E76\u4FDD\u5B58\uFF08\u5168\u7A0B\u672A\u843D\u76D8\u660E\u6587\uFF09");
            renderEditorBody();
          } else if (currentNote) {
            const updated = await vault.saveEncryptedNoteContent(currentNote.id, plaintext, {
              title: titleValue.trim() || void 0,
              tags
            });
            currentNote = updated;
            savedSnapshot = `${titleValue}\0${tagsInputValue}\0${plaintext}`;
            hasUnsaved = false;
            context.ui.showNotice("\u5DF2\u52A0\u5BC6\u4FDD\u5B58");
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
          "\u786E\u5B9A\u8981\u6C38\u4E45\u89E3\u5BC6\u5E76\u8FD8\u539F\u4E3A\u666E\u901A\u7B14\u8BB0\u5417\uFF1F\u8FD8\u539F\u540E\u660E\u6587\u5C06\u4FDD\u5B58\u5230\u672C\u5730\u5E76\u53C2\u4E0E\u540C\u6B65\u3002"
        );
        if (confirmed === false) return;
        saving = true;
        syncShell();
        try {
          await context.notes.update(currentNote.id, {
            title: titleValue.trim() || void 0,
            tags: parseTags(tagsInputValue),
            contentMarkdown: plaintext
          });
          hasUnsaved = false;
          context.ui.showNotice("\u7B14\u8BB0\u5DF2\u6C38\u4E45\u89E3\u5BC6\u8FD8\u539F\u4E3A\u666E\u901A\u7B14\u8BB0");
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
        const metaRow = el("div", "ee-vault-editor-meta");
        const titleInput = el("input", "ee-vault-input ee-vault-title-input");
        titleInput.type = "text";
        titleInput.placeholder = "\u7B14\u8BB0\u6807\u9898";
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
            const prefix = item.depth > 0 ? `${"\u3000".repeat(item.depth)}\u2514 ` : "";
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
        tagsInput.placeholder = "\u6807\u7B7E\uFF08\u9017\u53F7\u6216\u7A7A\u683C\u5206\u9694\uFF09";
        tagsInput.value = tagsInputValue;
        tagsInput.addEventListener("input", () => {
          tagsInputValue = tagsInput.value;
          updateDirty();
          syncShell();
        });
        metaRow.append(tagsInput);
        root.append(metaRow);
        const workspace = el("div", `ee-vault-editor-workspace mode-${viewMode}`);
        let previewPane = null;
        if (viewMode !== "preview") {
          const editorWrap = el("div", "ee-vault-editor-pane");
          const textarea = el("textarea", "ee-vault-textarea");
          textarea.placeholder = "\u5728\u6B64\u7F16\u5199 Markdown \u5185\u5BB9\uFF08\u652F\u6301 Cmd/Ctrl + S \u76F4\u63A5\u52A0\u5BC6\u4FDD\u5B58\uFF09\u2026";
          textarea.value = plaintext;
          textarea.addEventListener("input", () => {
            plaintext = textarea.value;
            updateDirty();
            if (previewPane) {
              previewPane.innerHTML = renderSafeMarkdownHtml(plaintext);
            }
            statBar.textContent = `\u5B57\u7B26\u6570\uFF1A${plaintext.length} \xB7 \u5FEB\u6377\u952E\uFF1ACmd/Ctrl + S \u4FDD\u5B58\u52A0\u5BC6`;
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
          `\u5B57\u7B26\u6570\uFF1A${plaintext.length} \xB7 \u5FEB\u6377\u952E\uFF1ACmd/Ctrl + S \u4FDD\u5B58\u52A0\u5BC6`
        );
        root.append(workspace, statBar);
        container.append(root);
      };
      const loadAndRender = async () => {
        if (disposed) return;
        syncShell();
        if (!vault.isUnlocked()) {
          await renderPasswordGate(container, vault, {
            title: "\u89E3\u9501\u5B89\u5168\u7F16\u8F91\u5668",
            subtitle: "\u8F93\u5165\u5168\u5C40\u4E3B\u5BC6\u7801\u540E\u89E3\u5BC6\u5F53\u524D\u7B14\u8BB0\u5E76\u5728\u5185\u5B58\u4E2D\u5B89\u5168\u7F16\u8F91",
            onUnlocked: () => loadAndRender()
          });
          return;
        }
        container.replaceChildren(el("div", "ee-vault-loading", "\u6B63\u5728\u89E3\u5BC6\u52A0\u8F7D\u7B14\u8BB0\u2026"));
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
              el("div", "ee-vault-empty", "\u672A\u6307\u5B9A\u8981\u6253\u5F00\u7684\u52A0\u5BC6\u7B14\u8BB0\uFF0C\u8BF7\u5148\u5728\u7F16\u8F91\u5668\u6253\u5F00\u4E00\u7BC7\u52A0\u5BC6\u7B14\u8BB0\u6216\u4ECE\u52A0\u5BC6\u4E2D\u5FC3\u9009\u62E9\u3002")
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
    }
  });
};

// src/panels/manager-panel.ts
var VAULT_MANAGER_PANEL_ID = "vault-manager";
var registerVaultManagerPanel = (context, vault) => {
  return context.ui.panels.register({
    id: VAULT_MANAGER_PANEL_ID,
    title: "\u7B14\u8BB0\u52A0\u5BC6\u4E2D\u5FC3",
    purpose: "dashboard",
    presentation: "dialog",
    mount(container, { shell, state }) {
      let disposed = false;
      let activeTab = "overview";
      let searchQuery = "";
      let overview = null;
      let busy = false;
      let tickTimer = null;
      if (state && typeof state === "object" && !Array.isArray(state)) {
        const initialTab = state.tab;
        if (initialTab === "overview" || initialTab === "notebooks" || initialTab === "tags" || initialTab === "security") {
          activeTab = initialTab;
        }
      }
      const syncShell = () => {
        if (disposed) return;
        const unlocked = vault.isUnlocked();
        shell.set({
          header: {
            title: "\u7B14\u8BB0\u52A0\u5BC6\u4FDD\u9669\u7BB1",
            description: unlocked ? `\u4F1A\u8BDD\u5DF2\u89E3\u9501 \xB7 ${formatRemainingTime(vault.getRemainingSeconds())}` : "\u652F\u6301\u5355\u7BC7\u7B14\u8BB0\u3001\u6307\u5B9A\u5206\u7C7B\uFF08\u7B14\u8BB0\u672C\uFF09\u4E0E\u6807\u7B7E\u7684 AES-256-GCM \u7AEF\u5230\u7AEF\u52A0\u5BC6",
            actions: unlocked ? [
              {
                id: "new-encrypted",
                label: "\u65B0\u5EFA\u52A0\u5BC6\u7B14\u8BB0",
                variant: "primary",
                disabled: busy
              },
              {
                id: "refresh",
                label: "\u5237\u65B0",
                variant: "default",
                disabled: busy
              },
              {
                id: "lock",
                label: "\u7ACB\u5373\u9501\u5B9A",
                variant: "ghost",
                disabled: busy
              }
            ] : []
          },
          toolbar: unlocked ? [
            {
              type: "tabs",
              key: "tab",
              value: activeTab,
              options: [
                { value: "overview", label: "\u603B\u89C8" },
                { value: "notebooks", label: "\u5206\u7C7B\uFF08\u7B14\u8BB0\u672C\uFF09" },
                { value: "tags", label: "\u6807\u7B7E" },
                { value: "security", label: "\u4E3B\u5BC6\u7801\u4E0E\u5DF2\u52A0\u5BC6" }
              ]
            },
            ...activeTab !== "overview" ? [
              {
                type: "search",
                key: "search",
                placeholder: "\u7B5B\u9009\u540D\u79F0\u6216\u6807\u9898\u2026",
                value: searchQuery
              }
            ] : []
          ] : [],
          onAction(actionId) {
            if (actionId === "refresh") {
              void loadData();
            } else if (actionId === "lock") {
              vault.lock();
              context.ui.showNotice("\u5DF2\u9501\u5B9A\u52A0\u5BC6\u4F1A\u8BDD");
            } else if (actionId === "new-encrypted") {
              void context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
                state: { mode: "create" }
              });
            }
          },
          onChange(key, value) {
            if (key === "tab" && (value === "overview" || value === "notebooks" || value === "tags" || value === "security")) {
              activeTab = value;
              searchQuery = "";
              syncShell();
              renderBody();
            } else if (key === "search") {
              searchQuery = value;
              renderBody();
            }
          }
        });
      };
      const runTask = async (task) => {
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
      const renderOverviewTab = (data) => {
        const wrap = el("div", "ee-vault-section");
        const stats = el("div", "ee-vault-stats-grid");
        const statItems = [
          { label: "\u5DF2\u52A0\u5BC6\u7B14\u8BB0", value: String(data.encryptedNotes.length) },
          { label: "\u53D7\u4FDD\u62A4\u5206\u7C7B\uFF08\u7B14\u8BB0\u672C\uFF09", value: String(data.rules.notebookIds.length) },
          { label: "\u53D7\u4FDD\u62A4\u6807\u7B7E", value: String(data.rules.tags.length) },
          { label: "\u5F85\u52A0\u5BC6\u53D7\u4FDD\u62A4\u7B14\u8BB0", value: String(data.protectedUnencryptedNotes.length) }
        ];
        for (const item of statItems) {
          const card = el("div", "ee-vault-stat-card");
          card.append(el("div", "ee-vault-stat-value", item.value), el("div", "ee-vault-stat-label", item.label));
          stats.append(card);
        }
        wrap.append(stats);
        if (data.protectedUnencryptedNotes.length > 0) {
          const banner = el("div", "ee-vault-banner ee-vault-banner-warn");
          const text = el(
            "div",
            "ee-vault-banner-text",
            `\u68C0\u6D4B\u5230\u53D7\u4FDD\u62A4\u7684\u5206\u7C7B\u6216\u6807\u7B7E\u4E0B\u6709 ${data.protectedUnencryptedNotes.length} \u7BC7\u666E\u901A\u7B14\u8BB0\u5C1A\u672A\u52A0\u5BC6\u3002`
          );
          const encryptAllBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "\u4E00\u952E\u52A0\u5BC6\u5168\u90E8\u5F85\u4FDD\u62A4\u7B14\u8BB0");
          encryptAllBtn.type = "button";
          encryptAllBtn.disabled = busy;
          encryptAllBtn.addEventListener("click", () => {
            void runTask(async () => {
              const res = await vault.encryptAllProtectedUnencrypted();
              context.ui.showNotice(formatBatchResult("\u5DF2\u52A0\u5BC6", res));
            });
          });
          banner.append(text, encryptAllBtn);
          wrap.append(banner);
        } else {
          const banner = el("div", "ee-vault-banner ee-vault-banner-ok");
          banner.textContent = "\u6240\u6709\u53D7\u4FDD\u62A4\u5206\u7C7B\u4E0E\u6807\u7B7E\u4E0B\u7684\u666E\u901A\u7B14\u8BB0\u5747\u5DF2\u5904\u4E8E\u52A0\u5BC6\u72B6\u6001\u3002";
          wrap.append(banner);
        }
        if (data.protectedSpecialCount > 0) {
          wrap.append(
            el(
              "p",
              "ee-vault-hint",
              `\u8BF4\u660E\uFF1A\u53D7\u4FDD\u62A4\u8303\u56F4\u5185\u5305\u542B ${data.protectedSpecialCount} \u7BC7\u7279\u6B8A\u7B14\u8BB0\uFF08\u56FE\u8868/\u8868\u683C/\u6D77\u62A5/\u4FE1\u606F\u56FE\u7B49\uFF09\uFF0C\u53D7\u5BBF\u4E3B API \u9650\u5236\u5DF2\u81EA\u52A8\u8DF3\u8FC7\u3002`
            )
          );
        }
        const tips = el("div", "ee-vault-card");
        tips.append(
          el("h4", "ee-vault-card-title", "\u4F7F\u7528\u8BF4\u660E"),
          el(
            "p",
            "ee-vault-hint",
            "1. \u5728\u300C\u5206\u7C7B\uFF08\u7B14\u8BB0\u672C\uFF09\u300D\u6216\u300C\u6807\u7B7E\u300D\u9875\u52FE\u9009\u81EA\u52A8\u4FDD\u62A4\u89C4\u5219\uFF0C\u6216\u76F4\u63A5\u70B9\u51FB\u53F3\u4FA7\u6309\u94AE\u5BF9\u67D0\u4E2A\u5206\u7C7B/\u6807\u7B7E\u4E00\u952E\u6279\u91CF\u52A0\u5BC6\u4E0E\u89E3\u5BC6\u3002"
          ),
          el(
            "p",
            "ee-vault-hint",
            "2. \u6253\u5F00\u4EFB\u610F\u52A0\u5BC6\u7B14\u8BB0\u65F6\uFF0C\u7F16\u8F91\u5668\u4E2D\u4F1A\u663E\u793A\u9501\u5C4F\u5361\u7247\uFF1B\u70B9\u51FB\u300C\u6253\u5F00\u5168\u5C4F\u5B89\u5168\u7F16\u8F91\u5668\u300D\u53EF\u5728\u5185\u5B58\u4E2D\u5B89\u5168\u7F16\u8F91\uFF0C\u660E\u6587\u6C38\u4E0D\u843D\u76D8\u3002"
          ),
          el(
            "p",
            "ee-vault-hint",
            "3. \u654F\u611F\u7B14\u8BB0\u5EFA\u8BAE\u76F4\u63A5\u70B9\u51FB\u53F3\u4E0A\u89D2\u300C\u65B0\u5EFA\u52A0\u5BC6\u7B14\u8BB0\u300D\uFF0C\u907F\u514D\u521D\u59CB\u660E\u6587\u6B8B\u7559\u5728\u5386\u53F2\u7248\u672C\u4E2D\u3002"
          )
        );
        wrap.append(tips);
        return wrap;
      };
      const renderNotebooksTab = (data) => {
        const wrap = el("div", "ee-vault-section");
        const flattened = flattenNotebooks(data.notebooks);
        const q = searchQuery.trim().toLowerCase();
        const filtered = q ? flattened.filter((item) => item.notebook.name.toLowerCase().includes(q)) : flattened;
        if (filtered.length === 0) {
          wrap.append(el("div", "ee-vault-empty", "\u6CA1\u6709\u5339\u914D\u7684\u7B14\u8BB0\u672C"));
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
                enabled ? `\u5DF2\u5F00\u542F\u7B14\u8BB0\u672C\u300C${nb.name}\u300D\u7684\u52A0\u5BC6\u4FDD\u62A4` : `\u5DF2\u53D6\u6D88\u7B14\u8BB0\u672C\u300C${nb.name}\u300D\u7684\u52A0\u5BC6\u4FDD\u62A4`
              );
            });
          });
          const nameSpan = el("span", "ee-vault-row-name", nb.name);
          const countBadge = el("span", "ee-vault-badge", `${nb.memoCount} \u7BC7`);
          left.append(checkbox, nameSpan, countBadge);
          if (isProtected) {
            left.append(el("span", "ee-vault-badge ee-vault-badge-accent", "\u5DF2\u4FDD\u62A4"));
          }
          const right = el("div", "ee-vault-row-actions");
          const encBtn = el("button", "ee-vault-btn ee-vault-btn-sm ee-vault-btn-primary", "\u52A0\u5BC6\u5168\u90E8");
          encBtn.type = "button";
          encBtn.disabled = busy;
          encBtn.addEventListener("click", () => {
            void runTask(async () => {
              const res = await vault.batchEncryptNotebook(nb.id);
              context.ui.showNotice(`\u7B14\u8BB0\u672C\u300C${nb.name}\u300D\uFF1A${formatBatchResult("\u5DF2\u52A0\u5BC6", res)}`);
            });
          });
          const decBtn = el("button", "ee-vault-btn ee-vault-btn-sm", "\u89E3\u5BC6\u5168\u90E8");
          decBtn.type = "button";
          decBtn.disabled = busy;
          decBtn.addEventListener("click", () => {
            const ok = globalThis.confirm?.(
              `\u786E\u5B9A\u8981\u6C38\u4E45\u89E3\u5BC6\u7B14\u8BB0\u672C\u300C${nb.name}\u300D\u4E0B\u7684\u5168\u90E8\u52A0\u5BC6\u7B14\u8BB0\u5417\uFF1F`
            );
            if (ok === false) return;
            void runTask(async () => {
              const res = await vault.batchDecryptNotebook(nb.id);
              context.ui.showNotice(`\u7B14\u8BB0\u672C\u300C${nb.name}\u300D\uFF1A${formatBatchResult("\u5DF2\u89E3\u5BC6", res)}`);
            });
          });
          right.append(encBtn, decBtn);
          row.append(left, right);
          list.append(row);
        }
        wrap.append(list);
        return wrap;
      };
      const renderTagsTab = (data) => {
        const wrap = el("div", "ee-vault-section");
        const q = searchQuery.trim().toLowerCase();
        const filtered = data.tags.filter((t) => !q ? true : t.name.toLowerCase().includes(q)).sort((a, b) => b.noteCount - a.noteCount || a.name.localeCompare(b.name, "zh-CN"));
        if (filtered.length === 0) {
          wrap.append(el("div", "ee-vault-empty", "\u5F53\u524D\u5DE5\u4F5C\u533A\u6682\u65E0\u5339\u914D\u7684\u6807\u7B7E"));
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
                enabled ? `\u5DF2\u5F00\u542F\u6807\u7B7E #${tag.name} \u7684\u52A0\u5BC6\u4FDD\u62A4` : `\u5DF2\u53D6\u6D88\u6807\u7B7E #${tag.name} \u7684\u52A0\u5BC6\u4FDD\u62A4`
              );
            });
          });
          const nameSpan = el("span", "ee-vault-row-name", `#${tag.name}`);
          const countBadge = el("span", "ee-vault-badge", `${tag.noteCount} \u7BC7`);
          left.append(checkbox, nameSpan, countBadge);
          if (isProtected) {
            left.append(el("span", "ee-vault-badge ee-vault-badge-accent", "\u5DF2\u4FDD\u62A4"));
          }
          const right = el("div", "ee-vault-row-actions");
          const encBtn = el("button", "ee-vault-btn ee-vault-btn-sm ee-vault-btn-primary", "\u52A0\u5BC6\u5168\u90E8");
          encBtn.type = "button";
          encBtn.disabled = busy;
          encBtn.addEventListener("click", () => {
            void runTask(async () => {
              const res = await vault.batchEncryptTag(tag.name);
              context.ui.showNotice(`\u6807\u7B7E #${tag.name}\uFF1A${formatBatchResult("\u5DF2\u52A0\u5BC6", res)}`);
            });
          });
          const decBtn = el("button", "ee-vault-btn ee-vault-btn-sm", "\u89E3\u5BC6\u5168\u90E8");
          decBtn.type = "button";
          decBtn.disabled = busy;
          decBtn.addEventListener("click", () => {
            const ok = globalThis.confirm?.(`\u786E\u5B9A\u8981\u6C38\u4E45\u89E3\u5BC6\u6807\u7B7E #${tag.name} \u4E0B\u7684\u5168\u90E8\u52A0\u5BC6\u7B14\u8BB0\u5417\uFF1F`);
            if (ok === false) return;
            void runTask(async () => {
              const res = await vault.batchDecryptTag(tag.name);
              context.ui.showNotice(`\u6807\u7B7E #${tag.name}\uFF1A${formatBatchResult("\u5DF2\u89E3\u5BC6", res)}`);
            });
          });
          right.append(encBtn, decBtn);
          row.append(left, right);
          list.append(row);
        }
        wrap.append(list);
        return wrap;
      };
      const renderSecurityTab = (data) => {
        const wrap = el("div", "ee-vault-section");
        const pwdCard = el("div", "ee-vault-card");
        pwdCard.append(
          el("h4", "ee-vault-card-title", "\u4FEE\u6539\u5168\u5C40\u4E3B\u5BC6\u7801"),
          el(
            "p",
            "ee-vault-hint",
            "\u4FEE\u6539\u4E3B\u5BC6\u7801\u65F6\u4F1A\u81EA\u52A8\u4F7F\u7528\u65B0\u5BC6\u7801\u91CD\u65B0\u52A0\u5BC6\u5DE5\u4F5C\u533A\u4E2D\u7684\u5168\u90E8\u5DF2\u52A0\u5BC6\u7B14\u8BB0\uFF0C\u5168\u8FC7\u7A0B\u91C7\u7528\u4E24\u9636\u6BB5\u6821\u9A8C\u786E\u4FDD\u5B89\u5168\u3002"
          )
        );
        const form = el("form", "ee-vault-inline-form");
        const oldInput = el("input", "ee-vault-input");
        oldInput.type = "password";
        oldInput.placeholder = "\u5F53\u524D\u4E3B\u5BC6\u7801";
        const newInput = el("input", "ee-vault-input");
        newInput.type = "password";
        newInput.placeholder = "\u65B0\u4E3B\u5BC6\u7801\uFF08\u81F3\u5C11 4 \u4F4D\uFF09";
        const confirmInput = el("input", "ee-vault-input");
        confirmInput.type = "password";
        confirmInput.placeholder = "\u786E\u8BA4\u65B0\u4E3B\u5BC6\u7801";
        const submitBtn = el("button", "ee-vault-btn ee-vault-btn-primary", "\u66F4\u65B0\u4E3B\u5BC6\u7801\u5E76\u91CD\u52A0\u5BC6");
        submitBtn.type = "submit";
        submitBtn.disabled = busy;
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          if (!oldInput.value || !newInput.value) {
            context.ui.showNotice("\u8BF7\u5B8C\u6574\u586B\u5199\u5F53\u524D\u5BC6\u7801\u548C\u65B0\u5BC6\u7801");
            return;
          }
          if (newInput.value !== confirmInput.value) {
            context.ui.showNotice("\u4E24\u6B21\u8F93\u5165\u7684\u65B0\u5BC6\u7801\u4E0D\u4E00\u81F4");
            return;
          }
          void runTask(async () => {
            const res = await vault.changeMasterPassword(oldInput.value, newInput.value);
            oldInput.value = "";
            newInput.value = "";
            confirmInput.value = "";
            context.ui.showNotice(`\u4E3B\u5BC6\u7801\u5DF2\u66F4\u65B0\uFF0C\u6210\u529F\u91CD\u52A0\u5BC6 ${res.reencrypted} \u7BC7\u7B14\u8BB0`);
          });
        });
        form.append(oldInput, newInput, confirmInput, submitBtn);
        pwdCard.append(form);
        wrap.append(pwdCard);
        const listCard = el("div", "ee-vault-card");
        listCard.append(el("h4", "ee-vault-card-title", `\u5DF2\u52A0\u5BC6\u7B14\u8BB0\u5217\u8868\uFF08${data.encryptedNotes.length} \u7BC7\uFF09`));
        const q = searchQuery.trim().toLowerCase();
        const filteredNotes = data.encryptedNotes.filter((n) => {
          if (!q) return true;
          const title = (n.title || "\u672A\u547D\u540D\u7B14\u8BB0").toLowerCase();
          return title.includes(q) || n.tags.some((t) => t.toLowerCase().includes(q));
        });
        if (filteredNotes.length === 0) {
          listCard.append(el("div", "ee-vault-empty", "\u6682\u65E0\u5DF2\u52A0\u5BC6\u7B14\u8BB0"));
        } else {
          const list = el("div", "ee-vault-list");
          for (const note of filteredNotes) {
            const row = el("div", "ee-vault-list-row");
            const left = el("div", "ee-vault-note-info");
            left.append(el("div", "ee-vault-row-name", `\u{1F512} ${note.title || "\u672A\u547D\u540D\u7B14\u8BB0"}`));
            const metaText = [
              note.tags.length > 0 ? note.tags.map((t) => `#${t}`).join(" ") : "\u65E0\u6807\u7B7E",
              `\u66F4\u65B0\u4E8E ${new Date(note.updatedAt).toLocaleString("zh-CN")}`
            ].join(" \xB7 ");
            left.append(el("div", "ee-vault-row-sub", metaText));
            const right = el("div", "ee-vault-row-actions");
            const openSecureBtn = el("button", "ee-vault-btn ee-vault-btn-sm ee-vault-btn-primary", "\u5B89\u5168\u7F16\u8F91");
            openSecureBtn.type = "button";
            openSecureBtn.addEventListener("click", () => {
              void context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
                state: { mode: "edit", noteId: note.id }
              });
            });
            const locateBtn = el("button", "ee-vault-btn ee-vault-btn-sm", "\u5B9A\u4F4D\u7B14\u8BB0");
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
            title: "\u89E3\u9501\u7B14\u8BB0\u52A0\u5BC6\u4E2D\u5FC3",
            subtitle: "\u8F93\u5165\u5168\u5C40\u4E3B\u5BC6\u7801\u4EE5\u7BA1\u7406\u53D7\u4FDD\u62A4\u7684\u5206\u7C7B\u3001\u6807\u7B7E\u53CA\u5DF2\u52A0\u5BC6\u7B14\u8BB0",
            onUnlocked: () => loadData()
          });
          return;
        }
        if (!overview) {
          container.replaceChildren(el("div", "ee-vault-loading", "\u6B63\u5728\u626B\u63CF\u5DE5\u4F5C\u533A\u7B14\u8BB0\u2026"));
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
      tickTimer = setInterval(() => {
        if (!disposed && vault.isUnlocked()) {
          syncShell();
        }
      }, 1e4);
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
    }
  });
};

// src/crypto.ts
var VAULT_FORMAT_VERSION = 1;
var DEFAULT_KDF_ITERATIONS = 31e4;
var SALT_BYTES = 16;
var IV_BYTES = 12;
var VERIFIER_MAGIC = "EDGEEVER_VAULT_MASTER_VERIFIER_V1";
var VaultDecryptionError = class extends Error {
  constructor(message = "\u89E3\u5BC6\u5931\u8D25\uFF1A\u5BC6\u7801\u9519\u8BEF\u6216\u5BC6\u6587\u5DF2\u635F\u574F") {
    super(message);
    this.name = "VaultDecryptionError";
  }
};
var textEncoder = new TextEncoder();
var textDecoder = new TextDecoder();
var getCrypto = () => {
  const c = globalThis.crypto;
  if (!c?.subtle) {
    throw new Error("\u5F53\u524D\u8FD0\u884C\u73AF\u5883\u4E0D\u652F\u6301 Web Crypto API\uFF0C\u65E0\u6CD5\u6267\u884C\u52A0\u5BC6\u64CD\u4F5C\u3002");
  }
  return c;
};
var bytesToBase64 = (bytes) => {
  let binary = "";
  const chunkSize = 32768;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
};
var base64ToBytes = (base64) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};
var toArrayBuffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
var deriveAesKey = async (password, salt, iterations) => {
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
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
};
var encryptText = async (plaintext, password, iterations = DEFAULT_KDF_ITERATIONS) => {
  if (!password) {
    throw new Error("\u5BC6\u7801\u4E0D\u80FD\u4E3A\u7A7A");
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
    ct: bytesToBase64(new Uint8Array(encrypted))
  };
};
var decryptText = async (payload, password) => {
  if (!password) {
    throw new VaultDecryptionError("\u8BF7\u8F93\u5165\u4E3B\u5BC6\u7801");
  }
  if (!payload || payload.v !== VAULT_FORMAT_VERSION || payload.alg !== "AES-256-GCM" || payload.kdf !== "PBKDF2-SHA256" || typeof payload.iter !== "number" || payload.iter < 1e4) {
    throw new VaultDecryptionError("\u5BC6\u6587\u683C\u5F0F\u4E0D\u53D7\u652F\u6301\u6216\u5DF2\u635F\u574F");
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
    throw new VaultDecryptionError("\u89E3\u5BC6\u5931\u8D25\uFF1A\u4E3B\u5BC6\u7801\u4E0D\u6B63\u786E\u6216\u5BC6\u6587\u5DF2\u88AB\u7BE1\u6539");
  }
};
var createMasterVerifier = async (password, iterations = DEFAULT_KDF_ITERATIONS) => {
  const payload = await encryptText(VERIFIER_MAGIC, password, iterations);
  return JSON.stringify(payload);
};
var verifyMasterPassword = async (verifierJson, password) => {
  try {
    const payload = JSON.parse(verifierJson);
    const decrypted = await decryptText(payload, password);
    return decrypted === VERIFIER_MAGIC;
  } catch {
    return false;
  }
};

// src/vault-service.ts
var MASTER_VERIFIER_SECRET_KEY = "vault.master.verifier";
var RULES_STORAGE_KEY = "vault.protection.rules";
var QUERY_PAGE_SIZE = 200;
var VaultService = class {
  context;
  unlockedPassword = null;
  lockTimer = null;
  expiresAt = null;
  listeners = /* @__PURE__ */ new Set();
  selfUpdatingNoteIds = /* @__PURE__ */ new Set();
  constructor(context) {
    this.context = context;
  }
  // ===== 会话与主密码管理 =====
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emitChange() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
      }
    }
  }
  async getSettings() {
    const [timeoutRaw, includeSubRaw, autoNotifyRaw] = await Promise.all([
      this.context.settings.get("session_timeout_minutes"),
      this.context.settings.get("include_sub_notebooks"),
      this.context.settings.get("auto_notify_unencrypted")
    ]);
    const timeoutNum = typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) ? timeoutRaw : 15;
    return {
      sessionTimeoutMinutes: Math.max(1, Math.min(240, Math.round(timeoutNum))),
      includeSubNotebooks: typeof includeSubRaw === "boolean" ? includeSubRaw : true,
      autoNotifyUnencrypted: typeof autoNotifyRaw === "boolean" ? autoNotifyRaw : true
    };
  }
  async hasMasterPassword() {
    const verifier = await this.context.secrets.get(MASTER_VERIFIER_SECRET_KEY);
    return Boolean(verifier);
  }
  isUnlocked() {
    if (!this.unlockedPassword) return false;
    if (this.expiresAt !== null && Date.now() >= this.expiresAt) {
      this.lock();
      return false;
    }
    return true;
  }
  getRemainingSeconds() {
    if (!this.isUnlocked() || this.expiresAt === null) return 0;
    return Math.max(0, Math.ceil((this.expiresAt - Date.now()) / 1e3));
  }
  getUnlockedPassword() {
    if (!this.isUnlocked()) return null;
    void this.touchSession();
    return this.unlockedPassword;
  }
  async setupMasterPassword(password) {
    if (password.length < 4) {
      throw new Error("\u4E3B\u5BC6\u7801\u957F\u5EA6\u81F3\u5C11\u9700\u8981 4 \u4F4D");
    }
    const verifier = await createMasterVerifier(password);
    await this.context.secrets.set(MASTER_VERIFIER_SECRET_KEY, verifier);
    await this.setSessionPassword(password);
  }
  async unlock(password) {
    const verifier = await this.context.secrets.get(MASTER_VERIFIER_SECRET_KEY);
    if (!verifier) {
      throw new Error("\u5C1A\u672A\u8BBE\u7F6E\u4E3B\u5BC6\u7801\uFF0C\u8BF7\u5148\u8BBE\u7F6E\u4E3B\u5BC6\u7801");
    }
    const ok = await verifyMasterPassword(verifier, password);
    if (!ok) return false;
    await this.setSessionPassword(password);
    return true;
  }
  async setSessionPassword(password) {
    const settings = await this.getSettings();
    const ttlMs = settings.sessionTimeoutMinutes * 6e4;
    this.unlockedPassword = password;
    this.expiresAt = Date.now() + ttlMs;
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = setTimeout(() => {
      this.lock();
    }, ttlMs);
    this.emitChange();
  }
  async touchSession() {
    if (!this.unlockedPassword) return;
    await this.setSessionPassword(this.unlockedPassword);
  }
  lock() {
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
  dispose() {
    this.lock();
    this.listeners.clear();
  }
  // ===== 分类（笔记本）与标签保护规则 =====
  async getRules() {
    const saved = await this.context.storage.get(RULES_STORAGE_KEY);
    return {
      notebookIds: Array.isArray(saved?.notebookIds) ? saved.notebookIds.filter((id) => typeof id === "string") : [],
      tags: Array.isArray(saved?.tags) ? saved.tags.filter((tag) => typeof tag === "string") : []
    };
  }
  async saveRules(rules) {
    const normalized = {
      notebookIds: Array.from(new Set(rules.notebookIds)),
      tags: Array.from(new Set(rules.tags))
    };
    await this.context.storage.set(RULES_STORAGE_KEY, normalized);
    this.emitChange();
  }
  async toggleNotebookProtection(notebookId) {
    const rules = await this.getRules();
    const exists = rules.notebookIds.includes(notebookId);
    const nextIds = exists ? rules.notebookIds.filter((id) => id !== notebookId) : [...rules.notebookIds, notebookId];
    await this.saveRules({ ...rules, notebookIds: nextIds });
    return !exists;
  }
  async toggleTagProtection(tagName) {
    const rules = await this.getRules();
    const exists = rules.tags.includes(tagName);
    const nextTags = exists ? rules.tags.filter((t) => t !== tagName) : [...rules.tags, tagName];
    await this.saveRules({ ...rules, tags: nextTags });
    return !exists;
  }
  expandProtectedNotebookIds(rootIds, notebooks, includeSubNotebooks) {
    const result = new Set(rootIds);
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
  isNoteMatchedByRules(note, expandedNotebookIds, protectedTagSet) {
    if (expandedNotebookIds.has(note.notebookId)) return true;
    for (const tag of note.tags) {
      if (protectedTagSet.has(tag)) return true;
    }
    return false;
  }
  isSelfUpdating(noteId) {
    return this.selfUpdatingNoteIds.has(noteId);
  }
  async withSelfUpdate(noteId, fn) {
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
  async fetchAllNotesWithContent() {
    const all = [];
    let offset = 0;
    while (true) {
      const page = await this.context.notes.queryContent({
        sort: "updated-desc",
        limit: QUERY_PAGE_SIZE,
        offset
      });
      all.push(...page.notes);
      if (page.nextOffset === null || page.notes.length === 0) break;
      offset = page.nextOffset;
    }
    return all;
  }
  async scanOverview() {
    const [notebooks, tags, rules, settings, allNotes] = await Promise.all([
      this.context.notebooks.list(),
      this.context.tags.list(),
      this.getRules(),
      this.getSettings(),
      this.fetchAllNotesWithContent()
    ]);
    const expandedNbIds = this.expandProtectedNotebookIds(
      rules.notebookIds,
      notebooks,
      settings.includeSubNotebooks
    );
    const protectedTagSet = new Set(rules.tags);
    const encryptedNotes = [];
    const protectedUnencryptedNotes = [];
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
      protectedSpecialCount
    };
  }
  // ===== 单篇加解密 =====
  async encryptNote(noteId, overridePlaintext) {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("\u4F1A\u8BDD\u5DF2\u9501\u5B9A\uFF0C\u8BF7\u5148\u8F93\u5165\u4E3B\u5BC6\u7801\u89E3\u9501");
    }
    const note = await this.context.notes.get(noteId);
    if (note.kind !== "text") {
      throw new Error("\u4EC5\u652F\u6301\u52A0\u5BC6\u666E\u901A\u6587\u672C\u7B14\u8BB0\uFF0C\u56FE\u8868/\u8868\u683C/\u6D77\u62A5\u7B49\u7279\u6B8A\u7B14\u8BB0\u6682\u4E0D\u652F\u6301\u52A0\u5BC6");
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
      plainLength: sourceMarkdown.length
    });
    return this.withSelfUpdate(note.id, async () => {
      return this.context.notes.update(note.id, {
        contentMarkdown: encryptedMarkdown
      });
    });
  }
  async saveEncryptedNoteContent(noteId, plaintext, options) {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("\u4F1A\u8BDD\u5DF2\u9501\u5B9A\uFF0C\u8BF7\u5148\u8F93\u5165\u4E3B\u5BC6\u7801\u89E3\u9501");
    }
    const payload = await encryptText(plaintext, password);
    const encryptedMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId,
      payload,
      plainLength: plaintext.length
    });
    return this.withSelfUpdate(noteId, async () => {
      return this.context.notes.update(noteId, {
        ...options?.title !== void 0 ? { title: options.title } : {},
        ...options?.tags !== void 0 ? { tags: options.tags } : {},
        contentMarkdown: encryptedMarkdown
      });
    });
  }
  async createEncryptedNote(input) {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("\u4F1A\u8BDD\u5DF2\u9501\u5B9A\uFF0C\u8BF7\u5148\u8F93\u5165\u4E3B\u5BC6\u7801\u89E3\u9501");
    }
    const payload = await encryptText(input.plaintext, password);
    const initialMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId: "pending",
      payload,
      plainLength: input.plaintext.length
    });
    const created = await this.context.notes.create({
      notebookId: input.notebookId,
      title: input.title || "\u672A\u547D\u540D\u52A0\u5BC6\u7B14\u8BB0",
      contentMarkdown: initialMarkdown,
      tags: input.tags ?? []
    });
    const finalMarkdown = formatEncryptedMarkdown({
      pluginId: this.context.pluginId,
      noteId: created.id,
      payload,
      plainLength: input.plaintext.length
    });
    return this.withSelfUpdate(created.id, async () => {
      return this.context.notes.update(created.id, {
        contentMarkdown: finalMarkdown
      });
    });
  }
  async decryptNoteContent(note) {
    const password = this.getUnlockedPassword();
    if (!password) {
      throw new Error("\u4F1A\u8BDD\u5DF2\u9501\u5B9A\uFF0C\u8BF7\u5148\u8F93\u5165\u4E3B\u5BC6\u7801\u89E3\u9501");
    }
    const payload = parseVaultPayload(note.contentMarkdown);
    if (!payload) {
      throw new Error("\u8BE5\u7B14\u8BB0\u672A\u5305\u542B\u6709\u6548\u7684\u52A0\u5BC6\u6570\u636E");
    }
    return decryptText(payload, password);
  }
  async decryptNotePermanently(noteId) {
    const note = await this.context.notes.get(noteId);
    const plaintext = await this.decryptNoteContent(note);
    return this.withSelfUpdate(note.id, async () => {
      return this.context.notes.update(note.id, {
        contentMarkdown: plaintext
      });
    });
  }
  // ===== 批量加解密 =====
  async runBatchEncrypt(notes) {
    const result = {
      processed: 0,
      skippedEncrypted: 0,
      skippedPlain: 0,
      skippedSpecial: 0,
      failed: 0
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
  async runBatchDecrypt(notes) {
    const result = {
      processed: 0,
      skippedEncrypted: 0,
      skippedPlain: 0,
      skippedSpecial: 0,
      failed: 0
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
  async batchEncryptNotebook(notebookId) {
    const [notebooks, settings, allNotes] = await Promise.all([
      this.context.notebooks.list(),
      this.getSettings(),
      this.fetchAllNotesWithContent()
    ]);
    const targetIds = this.expandProtectedNotebookIds(
      [notebookId],
      notebooks,
      settings.includeSubNotebooks
    );
    const targetNotes = allNotes.filter((note) => targetIds.has(note.notebookId));
    return this.runBatchEncrypt(targetNotes);
  }
  async batchDecryptNotebook(notebookId) {
    const [notebooks, settings, allNotes] = await Promise.all([
      this.context.notebooks.list(),
      this.getSettings(),
      this.fetchAllNotesWithContent()
    ]);
    const targetIds = this.expandProtectedNotebookIds(
      [notebookId],
      notebooks,
      settings.includeSubNotebooks
    );
    const targetNotes = allNotes.filter((note) => targetIds.has(note.notebookId));
    return this.runBatchDecrypt(targetNotes);
  }
  async batchEncryptTag(tagName) {
    const allNotes = await this.fetchAllNotesWithContent();
    const targetNotes = allNotes.filter((note) => note.tags.includes(tagName));
    return this.runBatchEncrypt(targetNotes);
  }
  async batchDecryptTag(tagName) {
    const allNotes = await this.fetchAllNotesWithContent();
    const targetNotes = allNotes.filter((note) => note.tags.includes(tagName));
    return this.runBatchDecrypt(targetNotes);
  }
  async encryptAllProtectedUnencrypted() {
    const overview = await this.scanOverview();
    return this.runBatchEncrypt(overview.protectedUnencryptedNotes);
  }
  // ===== 修改主密码（自动重加密全部已加密笔记） =====
  async changeMasterPassword(oldPassword, newPassword) {
    if (newPassword.length < 4) {
      throw new Error("\u65B0\u4E3B\u5BC6\u7801\u957F\u5EA6\u81F3\u5C11\u9700\u8981 4 \u4F4D");
    }
    const verifier = await this.context.secrets.get(MASTER_VERIFIER_SECRET_KEY);
    if (!verifier) {
      throw new Error("\u5C1A\u672A\u8BBE\u7F6E\u4E3B\u5BC6\u7801");
    }
    const valid = await verifyMasterPassword(verifier, oldPassword);
    if (!valid) {
      throw new Error("\u5F53\u524D\u4E3B\u5BC6\u7801\u4E0D\u6B63\u786E");
    }
    const allNotes = await this.fetchAllNotesWithContent();
    const prepared = [];
    let failed = 0;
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
          plainLength: plaintext.length
        });
        prepared.push({ noteId: note.id, nextMarkdown });
      } catch {
        failed += 1;
      }
    }
    if (failed > 0) {
      throw new Error(
        `\u6709 ${failed} \u7BC7\u52A0\u5BC6\u7B14\u8BB0\u65E0\u6CD5\u7528\u5F53\u524D\u4E3B\u5BC6\u7801\u89E3\u5BC6\uFF0C\u5DF2\u4E2D\u6B62\u4FEE\u6539\uFF08\u672A\u6539\u52A8\u4EFB\u4F55\u7B14\u8BB0\u548C\u4E3B\u5BC6\u7801\uFF09`
      );
    }
    let reencrypted = 0;
    for (const item of prepared) {
      await this.withSelfUpdate(item.noteId, async () => {
        await this.context.notes.update(item.noteId, {
          contentMarkdown: item.nextMarkdown
        });
      });
      reencrypted += 1;
    }
    const nextVerifier = await createMasterVerifier(newPassword);
    await this.context.secrets.set(MASTER_VERIFIER_SECRET_KEY, nextVerifier);
    await this.setSessionPassword(newPassword);
    return { reencrypted, failed };
  }
};

// src/index.ts
var plugin = {
  activate(context) {
    const vault = new VaultService(context);
    const disposers = [];
    const notifiedAt = /* @__PURE__ */ new Map();
    disposers.push(registerVaultLockEmbed(context, vault));
    disposers.push(registerVaultEditorPanel(context, vault));
    disposers.push(registerVaultManagerPanel(context, vault));
    disposers.push(
      context.commands.register({
        id: "open-vault-manager",
        title: "\u6253\u5F00\u7B14\u8BB0\u52A0\u5BC6\u4E2D\u5FC3",
        listed: true,
        menu: true,
        async run() {
          await context.ui.panels.open(VAULT_MANAGER_PANEL_ID, {
            state: { tab: "overview" }
          });
        }
      })
    );
    disposers.push(
      context.commands.register({
        id: "encrypt-current-note",
        title: "\u52A0\u5BC6\u5F53\u524D\u7B14\u8BB0",
        listed: true,
        menu: true,
        async run() {
          const activeDoc = await context.editor.getDocument();
          if (!activeDoc) {
            context.ui.showNotice("\u8BF7\u5148\u6253\u5F00\u4E00\u7BC7\u9700\u8981\u52A0\u5BC6\u7684\u7B14\u8BB0");
            return;
          }
          if (isEncryptedMarkdown(activeDoc.contentMarkdown)) {
            context.ui.showNotice("\u5F53\u524D\u7B14\u8BB0\u5DF2\u7ECF\u5904\u4E8E\u52A0\u5BC6\u72B6\u6001");
            return;
          }
          if (!vault.isUnlocked()) {
            context.ui.showNotice("\u8BF7\u5148\u5728\u7B14\u8BB0\u52A0\u5BC6\u4E2D\u5FC3\u8F93\u5165\u4E3B\u5BC6\u7801\u89E3\u9501\u4F1A\u8BDD");
            await context.ui.panels.open(VAULT_MANAGER_PANEL_ID, {
              state: { tab: "overview" }
            });
            return;
          }
          try {
            await vault.encryptNote(activeDoc.noteId, activeDoc.contentMarkdown);
            context.ui.showNotice("\u5F53\u524D\u7B14\u8BB0\u5DF2\u52A0\u5BC6\u4FDD\u62A4");
          } catch (err) {
            context.ui.showNotice(err instanceof Error ? err.message : String(err));
          }
        }
      })
    );
    disposers.push(
      context.commands.register({
        id: "open-secure-editor",
        title: "\u5728\u5B89\u5168\u7F16\u8F91\u5668\u4E2D\u6253\u5F00\u5F53\u524D\u7B14\u8BB0",
        listed: true,
        menu: true,
        async run() {
          const activeDoc = await context.editor.getDocument();
          if (!activeDoc) {
            context.ui.showNotice("\u8BF7\u5148\u6253\u5F00\u4E00\u7BC7\u52A0\u5BC6\u7B14\u8BB0");
            return;
          }
          await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
            state: { mode: "edit", noteId: activeDoc.noteId }
          });
        }
      })
    );
    disposers.push(
      context.commands.register({
        id: "new-encrypted-note",
        title: "\u65B0\u5EFA\u52A0\u5BC6\u7B14\u8BB0\uFF08\u660E\u6587\u4E0D\u843D\u76D8\uFF09",
        listed: true,
        menu: true,
        async run() {
          await context.ui.panels.open(VAULT_EDITOR_PANEL_ID, {
            state: { mode: "create" }
          });
        }
      })
    );
    disposers.push(
      context.commands.register({
        id: "encrypt-protected-notes",
        title: "\u4E00\u952E\u52A0\u5BC6\u53D7\u4FDD\u62A4\u5206\u7C7B\u4E0E\u6807\u7B7E\u7684\u7B14\u8BB0",
        listed: true,
        menu: true,
        async run() {
          if (!vault.isUnlocked()) {
            context.ui.showNotice("\u8BF7\u5148\u8F93\u5165\u4E3B\u5BC6\u7801\u89E3\u9501\u4F1A\u8BDD");
            await context.ui.panels.open(VAULT_MANAGER_PANEL_ID, {
              state: { tab: "overview" }
            });
            return;
          }
          try {
            const res = await vault.encryptAllProtectedUnencrypted();
            if (res.processed === 0 && res.failed === 0) {
              context.ui.showNotice("\u53D7\u4FDD\u62A4\u5206\u7C7B\u4E0E\u6807\u7B7E\u4E0B\u6CA1\u6709\u5F85\u52A0\u5BC6\u7684\u65B0\u7B14\u8BB0");
            } else {
              context.ui.showNotice(formatBatchResult("\u6279\u91CF\u52A0\u5BC6\u5B8C\u6210\uFF1A", res));
            }
          } catch (err) {
            context.ui.showNotice(err instanceof Error ? err.message : String(err));
          }
        }
      })
    );
    disposers.push(
      context.commands.register({
        id: "lock-vault-session",
        title: "\u7ACB\u5373\u9501\u5B9A\u52A0\u5BC6\u4F1A\u8BDD",
        listed: false,
        menu: true,
        run() {
          vault.lock();
          context.ui.showNotice("\u52A0\u5BC6\u4F1A\u8BDD\u5DF2\u9501\u5B9A\uFF0C\u5185\u5B58\u5BC6\u94A5\u5DF2\u6E05\u9664");
        }
      })
    );
    const checkProtectedNoteNotice = async (note) => {
      if (!note || note.kind !== "text") return;
      if (vault.isSelfUpdating(note.id)) return;
      if (isEncryptedMarkdown(note.contentMarkdown)) return;
      const lastNotified = notifiedAt.get(note.id) ?? 0;
      if (Date.now() - lastNotified < 3e4) return;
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
          `\u7B14\u8BB0\u300C${note.title || "\u672A\u547D\u540D"}\u300D\u4F4D\u4E8E\u53D7\u4FDD\u62A4\u7684\u5206\u7C7B\u6216\u6807\u7B7E\u4E0B\uFF0C\u53EF\u5728\u52A0\u5BC6\u4E2D\u5FC3\u6216\u547D\u4EE4\u9762\u677F\u4E00\u952E\u52A0\u5BC6\u3002`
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
        }
      }
      vault.dispose();
    };
  }
};
var index_default = plugin;
export {
  index_default as default
};
