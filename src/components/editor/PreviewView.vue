<template>
  <div ref="previewEl" class="md-preview markdown-rendered" @click="onClick" @wheel="onWheel" />
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { api } from "../../ipc/tauri";
import { useEditorStore } from "../../stores/editor";
import { useNotesIndexStore } from "../../stores/notesIndex";
import { useSettingsStore } from "../../stores/settings";
import { useUiStore } from "../../stores/ui";
import {
  emdAssetUrl,
  emdExternalUrl,
  extractBlock,
  extractSection,
  fileUrlToPath,
  renderMarkdown,
  resolveImageSrc,
  slugify,
} from "../../lib/markdown/renderer";
import { isImageName, resolveTarget } from "../../lib/markdown/links";
import { copyText } from "../../lib/clipboard";
import { t } from "../../i18n";
import { clamp01, isScrollSyncLocked, lockScrollSync } from "../../lib/scrollSync";

const editor = useEditorStore();
const indexStore = useNotesIndexStore();
const settings = useSettingsStore();
const ui = useUiStore();
const previewEl = ref<HTMLElement>();
const emit = defineEmits<{ jump: [target: { path?: string; anchor?: string; line?: number }] }>();

/** 当前渲染上下文（html 与 fillEmbeds 共用） */
const renderOpts = computed(() => ({
  resolveNote: (tgt: string) => resolveTarget(tgt, indexStore.notes).path,
  attachmentsDir: settings.data.attachments_dir,
  sourcePath: editor.activePath,
  assetPaths: (indexStore.assetVersion, indexStore.assets),
}));

// ---- 防抖渲染：打字时 120ms 防抖避免大文档卡顿，切换文件时立即渲染 ----
const debouncedContent = ref(editor.content);
let renderTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => editor.openToken,
  () => {
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = null;
    }
    debouncedContent.value = editor.content;
  },
);

watch(
  () => editor.content,
  (val) => {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      renderTimer = null;
      debouncedContent.value = val;
    }, 120);
  },
);

const html = computed(() => {
  if (!editor.activePath) return "";
  return renderMarkdown(debouncedContent.value, renderOpts.value);
});

// 跟踪通过 createObjectURL 生成的 blob URL，重渲染/卸载时统一回收防内存泄漏
let activeBlobUrls: string[] = [];
function revokeBlobs() {
  for (const u of activeBlobUrls) URL.revokeObjectURL(u);
  activeBlobUrls = [];
}

let renderSeq = 0;
async function applyHtml(keepScroll: boolean) {
  const root = previewEl.value;
  if (!root) return;
  const seq = ++renderSeq;
  const keepLine = keepScroll ? previewTopLine() : 0;
  revokeBlobs();
  root.innerHTML = html.value;
  await fillEmbeds(root, 0);
  if (seq !== renderSeq) return;
  await fixupRawImages(root);
  if (seq !== renderSeq) return;
  if (keepScroll) scrollToLine(keepLine);
  handlePendingJump();
}

let lastRenderedPath = "";
watch(html, () => {
  const sameDoc = editor.activePath === lastRenderedPath;
  lastRenderedPath = editor.activePath;
  void applyHtml(sameDoc);
});

// 切换笔记时清理图片错误计数
watch(
  () => editor.activePath,
  () => imgErrCount.clear(),
);

// Ctrl+滚轮缩放（与源码区保持一致）
function onWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  if (e.deltaY < 0) editor.zoomIn();
  else if (e.deltaY > 0) editor.zoomOut();
}

// 接收编辑器滚动上报 → 预览按锚点对齐（分屏滚动同步）
function onSourceScroll(e: Event) {
  if (isScrollSyncLocked() || editor.mode !== "split") return;
  const { line, frac } = (e as CustomEvent<{ line: number; frac: number }>).detail;
  scrollToLine(line + frac);
}

function onGotoAnchor(e: Event) {
  const anchor = (e as CustomEvent<string>).detail;
  if (anchor) scrollAnchor(anchor);
}

function onGotoLinePreview(e: Event) {
  if (editor.mode !== "preview") return;
  const d = (e as CustomEvent<number | { line: number }>).detail;
  const line = typeof d === "number" ? d : d.line;
  scrollToLine(line);
}

onMounted(async () => {
  previewEl.value?.addEventListener("error", onImageError, true);
  previewEl.value?.addEventListener("scroll", onPreviewScroll);
  window.addEventListener("emd-scroll-source", onSourceScroll);
  window.addEventListener("emd-goto-anchor", onGotoAnchor);
  window.addEventListener("emd-goto-line", onGotoLinePreview);
  lastRenderedPath = editor.activePath;
  if (previewEl.value && html.value) {
    await applyHtml(false);
  }
});

onUnmounted(() => {
  if (renderTimer) clearTimeout(renderTimer);
  revokeBlobs();
  previewEl.value?.removeEventListener("error", onImageError, true);
  previewEl.value?.removeEventListener("scroll", onPreviewScroll);
  window.removeEventListener("emd-scroll-source", onSourceScroll);
  window.removeEventListener("emd-goto-anchor", onGotoAnchor);
  window.removeEventListener("emd-goto-line", onGotoLinePreview);
});

// ---- 分屏滚动同步：预览侧 ----
function contentTop(root: HTMLElement, el: HTMLElement): number {
  return el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
}

function previewTopLine(): number {
  const root = previewEl.value;
  if (!root) return 0;
  const y = root.scrollTop + 8;
  let top: HTMLElement | null = null;
  let next: HTMLElement | null = null;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-ls]"))) {
    if (contentTop(root, el) <= y) top = el;
    else {
      next = el;
      break;
    }
  }
  if (!top) return 0;
  const ls = Number(top.dataset.ls);
  const le = Number(top.dataset.le);
  if (next) {
    const span = Math.max(1, contentTop(root, next) - contentTop(root, top));
    const frac = clamp01((y - contentTop(root, top)) / span);
    return ls + frac * Math.max(0, Number(next.dataset.ls) - ls);
  }
  const f = clamp01((y - contentTop(root, top)) / Math.max(1, top.offsetHeight));
  return ls + f * Math.max(1, le - 1 - ls);
}

function scrollToLine(line: number) {
  const root = previewEl.value;
  if (!root) return;
  const blocks = root.querySelectorAll<HTMLElement>("[data-ls]");
  if (!blocks.length) return;
  let top: HTMLElement | null = null;
  let next: HTMLElement | null = null;
  for (const el of Array.from(blocks)) {
    if (Number(el.dataset.ls) <= line) top = el;
    else {
      next = el;
      break;
    }
  }
  if (!top) {
    lockScrollSync();
    root.scrollTop = 0;
    return;
  }
  let target = contentTop(root, top) - 8;
  if (next) {
    const span = Math.max(1, Number(next.dataset.ls) - Number(top.dataset.ls));
    const frac = clamp01((line - Number(top.dataset.ls)) / span);
    target = contentTop(root, top) + frac * (contentTop(root, next) - contentTop(root, top)) - 8;
  }
  lockScrollSync();
  root.scrollTop = Math.max(0, target);
}

function onPreviewScroll() {
  if (isScrollSyncLocked() || editor.mode !== "split") return;
  window.dispatchEvent(new CustomEvent("emd-scroll-preview", { detail: { line: previewTopLine() } }));
}

// ---- 原生 <img> 后置修正 ----
async function fixupRawImages(root: HTMLElement) {
  for (const img of Array.from(root.querySelectorAll("img"))) {
    const src = img.getAttribute("src") || "";
    if (!src) continue;
    if (/^file:/i.test(src)) {
      try {
        const bytes = await api.readExternalBinary(fileUrlToPath(src));
        const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
        activeBlobUrls.push(blobUrl);
        img.src = blobUrl;
      } catch {
        /* 读取失败交给 error 占位 */
      }
    } else if (!/^(https?:|data:|blob:|emdasset:)/i.test(src)) {
      img.src = emdAssetUrl(resolveImageSrc(src, renderOpts.value));
    }
  }
}

// ---- 图片加载失败：外链走 Rust 代理下载，库内刷新注册表重试 ----
const imgErrCount = new Map<string, number>();
const extUrlCache = new Map<string, string>();

function onImageError(ev: ErrorEvent) {
  const el = ev.target as HTMLElement | null;
  if (!(el instanceof HTMLImageElement) || !previewEl.value?.contains(el)) return;
  const src = el.getAttribute("src") || "";
  const isHttp = /^https?:/i.test(src) && !/emdasset/i.test(src);
  const isFile = /^file:/i.test(src);
  const isExtCache = /emdasset[^/]*\/external\//i.test(src);
  const count = (imgErrCount.get(src) || 0) + 1;
  imgErrCount.set(src, count);
  if (count === 1 && !isExtCache) {
    if (isHttp) {
      const cached = extUrlCache.get(src);
      if (cached) {
        el.src = cached;
        return;
      }
      api
        .fetchExternalImage(src)
        .catch(() => api.fetchExternalImage(src))
        .then((name) => {
          const u = emdExternalUrl(name);
          extUrlCache.set(src, u);
          if (el.isConnected) el.src = u;
        })
        .catch(() => showImgPlaceholder(el, src, true));
      return;
    }
    if (!isFile) {
      indexStore.refreshAssets();
      return;
    }
  }
  showImgPlaceholder(el, src, isHttp || isFile || isExtCache);
}

function showImgPlaceholder(el: HTMLImageElement, src: string, isExternal: boolean) {
  let name = src;
  try {
    name = decodeURIComponent(src.split("/").pop() || src);
  } catch {
    /* 保留原文 */
  }
  const ph = document.createElement("div");
  ph.className = "md-img-missing";
  ph.textContent = `${isExternal ? t("pv.imgLoadFail") : t("pv.imgMissing")}  ${name}`;
  el.replaceWith(ph);
}

// ---- 嵌入内容异步填充（![[ ]]） ----
async function fillEmbeds(root: HTMLElement, depth: number) {
  if (depth > 3) return;
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(".emd-embed"));
  for (const node of nodes) {
    const target = node.dataset.embedTarget || "";
    const sub = node.dataset.embedSub || "";
    if (!target && !sub) continue;
    try {
      if (isImageName(target)) {
        const rel = resolveImageSrc(target, renderOpts.value);
        const alt = target.replace(/"/g, "&quot;");
        node.innerHTML = `<img src="${emdAssetUrl(rel)}" alt="${alt}" />`;
        continue;
      }
      const resolved = resolveTarget(target, indexStore.notes).path;
      if (!resolved) {
        node.innerHTML = `<div class="emd-embed-missing">${t("pv.notFound").replace("{name}", target || sub)}</div>`;
        continue;
      }
      const raw = await api.readTextFile(resolved);
      const noteIndex = indexStore.byPath[resolved];
      let body = raw;
      if (sub.startsWith("^")) {
        body = extractBlock(raw, sub.slice(1));
      } else if (sub) {
        body = extractSection(raw, sub);
      }
      const inner = renderMarkdown(body, {
        ...renderOpts.value,
        sourcePath: resolved,
      });
      const title = noteIndex?.title || target;
      node.innerHTML = `<div class="emd-embed-head"><a class="internal-link" data-target="${target}" data-subpath="" href="javascript:void(0)">${title}</a></div><div class="emd-embed-body">${inner}</div>`;
      await fillEmbeds(node, depth + 1);
    } catch {
      node.innerHTML = `<div class="emd-embed-missing">${t("pv.readFail")}</div>`;
    }
  }
}

// ---- 点击：任务复选框 / 代码块复制 / 内链跳转 / 标签 / 外链 ----
function onClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;

  // 1) 交互式任务复选框：直接修改源 md 对应行 [ ] ↔ [x]
  if (target instanceof HTMLInputElement && target.classList.contains("md-task")) {
    const lineStr = target.dataset.taskLine;
    if (lineStr !== undefined) {
      const lineIdx = Number(lineStr);
      const lines = editor.content.split("\n");
      if (lineIdx >= 0 && lineIdx < lines.length) {
        const re = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/;
        const m = re.exec(lines[lineIdx]);
        if (m) {
          const nextMark = target.checked ? "x" : " ";
          lines[lineIdx] = lines[lineIdx].replace(re, `$1${nextMark}$3`);
          const nextDoc = lines.join("\n");
          debouncedContent.value = nextDoc;
          editor.setContent(nextDoc);
        }
      }
    }
    return;
  }

  // 2) 代码块一键复制
  const copyBtn = target.closest<HTMLButtonElement>(".md-code-copy");
  if (copyBtn) {
    const wrap = copyBtn.closest(".md-code-wrap");
    const codeText = wrap?.querySelector("pre code")?.textContent ?? "";
    void copyText(codeText).then((ok) => {
      if (!ok) return;
      const orig = t("ed.codeCopy");
      copyBtn.textContent = t("ed.codeCopied");
      copyBtn.classList.add("is-copied");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.textContent = orig;
          copyBtn.classList.remove("is-copied");
        }
      }, 1500);
    });
    return;
  }

  // 3) 链接与标签
  const a = target.closest("a");
  if (!a) return;
  if (a.classList.contains("internal-link")) {
    const tgt = a.dataset.target || "";
    const sub = a.dataset.subpath || "";
    void goInternal(tgt, sub);
  } else if (a.classList.contains("md-tag")) {
    ui.leftVisible = true;
    ui.leftTab = "tags";
    window.dispatchEvent(new CustomEvent("emd-select-tag", { detail: a.dataset.tag }));
  } else if (a.href && /^https?:/i.test(a.href)) {
    ev.preventDefault();
    window.open(a.href, "_blank");
  }
}

async function goInternal(target: string, sub: string) {
  if (!target && sub) {
    if (sub.startsWith("^")) {
      scrollBlock(sub.slice(1));
    } else {
      scrollAnchor(sub);
    }
    return;
  }
  const res = resolveTarget(target, indexStore.notes);
  if (!res.path) {
    if (confirm(`${t("pv.createConfirm").replace("{name}", target)}`)) {
      const { useVaultStore } = await import("../../stores/vault");
      const vault = useVaultStore();
      await vault.newNote(null, target);
    }
    return;
  }
  if (sub.startsWith("^")) {
    const noteIdx = indexStore.byPath[res.path];
    const blk = noteIdx?.block_ids.find((b) => b.id === sub.slice(1));
    emit("jump", { path: res.path, line: blk?.line });
  } else if (sub) {
    emit("jump", { path: res.path, anchor: sub });
  } else {
    emit("jump", { path: res.path });
  }
}

function scrollAnchor(headingText: string) {
  const slug = slugify(headingText);
  const el =
    previewEl.value?.querySelector(`#emd-h-${CSS.escape(slug)}`) ||
    Array.from(previewEl.value?.querySelectorAll("[data-heading]") || []).find(
      (e) => (e as HTMLElement).dataset.heading === headingText,
    );
  el?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function scrollBlock(id: string) {
  const noteIdx = indexStore.byPath[editor.activePath];
  const blk = noteIdx?.block_ids.find((b) => b.id === id);
  if (blk && ui.view === "editor") {
    if (editor.mode === "preview") scrollToLine(blk.line);
    else window.dispatchEvent(new CustomEvent("emd-goto-line", { detail: blk.line }));
  }
}

function handlePendingJump() {
  const jump = editor.pendingJump;
  if (!jump) return;
  editor.pendingJump = null;
  if (jump.anchor) setTimeout(() => scrollAnchor(jump.anchor!), 50);
  if (jump.line !== undefined) {
    if (editor.mode === "preview") {
      setTimeout(() => scrollToLine(jump.line!), 50);
    } else {
      setTimeout(
        () => window.dispatchEvent(new CustomEvent("emd-goto-line", { detail: jump.line })),
        50,
      );
    }
  }
}
</script>

<style>
.md-preview {
  height: 100%;
  overflow-y: auto;
  padding: 24px 32px 60vh;
  background: var(--background-primary);
  color: var(--text-normal);
  font-family: var(--font-text);
  font-size: var(--font-text-size);
  line-height: 1.65;
  user-select: text;
}

/* ---------- Obsidian 风格 markdown 渲染 ---------- */
.markdown-rendered h1,
.markdown-rendered h2,
.markdown-rendered h3,
.markdown-rendered h4,
.markdown-rendered h5,
.markdown-rendered h6 {
  font-weight: 650;
  line-height: 1.35;
  margin: 1.4em 0 0.5em;
  scroll-margin-top: 16px;
}
.markdown-rendered h1 { font-size: 1.75em; }
.markdown-rendered h2 { font-size: 1.5em; }
.markdown-rendered h3 { font-size: 1.25em; }
.markdown-rendered h4 { font-size: 1.1em; }
.markdown-rendered p { margin: 0.4em 0 0.9em; }
.markdown-rendered ul,
.markdown-rendered ol { margin: 0.4em 0 0.9em; padding-left: 1.6em; }
.markdown-rendered li { margin: 0.18em 0; }
.markdown-rendered li.md-task-item {
  list-style: none;
  margin-left: -1.35em;
}
.markdown-rendered li.md-task-item.is-done {
  color: var(--text-muted);
  text-decoration: line-through;
}
.markdown-rendered blockquote {
  border-left: 3px solid var(--blockquote-border-color);
  margin: 0.9em 0;
  padding: 0.1em 1em;
  color: var(--text-muted);
}

/* ---------- Callouts（Obsidian / GitHub 风格） ---------- */
.markdown-rendered blockquote.md-callout {
  border-left-width: 3px;
  border-radius: 0 var(--radius-m) var(--radius-m) 0;
  background: var(--background-secondary);
  padding: 10px 14px;
  color: var(--text-normal);
}
.markdown-rendered blockquote.md-callout .md-callout-title {
  font-weight: 650;
  font-size: 0.92em;
  margin-bottom: 4px;
}
.markdown-rendered blockquote.md-callout > p:last-child {
  margin-bottom: 0;
}
.markdown-rendered blockquote.md-callout-note {
  border-left-color: var(--callout-note);
}
.markdown-rendered blockquote.md-callout-note .md-callout-title {
  color: var(--callout-note);
}
.markdown-rendered blockquote.md-callout-tip {
  border-left-color: var(--callout-tip);
}
.markdown-rendered blockquote.md-callout-tip .md-callout-title {
  color: var(--callout-tip);
}
.markdown-rendered blockquote.md-callout-warn {
  border-left-color: var(--callout-warn);
}
.markdown-rendered blockquote.md-callout-warn .md-callout-title {
  color: var(--callout-warn);
}
.markdown-rendered blockquote.md-callout-danger {
  border-left-color: var(--callout-danger);
}
.markdown-rendered blockquote.md-callout-danger .md-callout-title {
  color: var(--callout-danger);
}

/* ---------- 代码与围栏代码块（带语言标签 + 复制按钮） ---------- */
.markdown-rendered code {
  font-family: var(--font-mono);
  font-size: 0.86em;
  background: var(--code-background);
  color: var(--code-normal);
  border-radius: var(--radius-s);
  padding: 0.1em 0.35em;
}
.markdown-rendered .md-code-wrap {
  position: relative;
  margin: 0.9em 0;
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  overflow: hidden;
}
.markdown-rendered .md-code-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
  border-bottom: 1px solid var(--background-modifier-border);
  background: var(--background-secondary-alt);
  user-select: none;
}
.markdown-rendered .md-code-lang {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-faint);
  text-transform: lowercase;
}
.markdown-rendered .md-code-copy {
  font-family: var(--font-ui);
  font-size: 11px;
  color: var(--text-muted);
  padding: 2px 8px;
  border-radius: var(--radius-s);
  cursor: pointer;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.markdown-rendered .md-code-copy:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.markdown-rendered .md-code-copy.is-copied {
  color: var(--text-success);
}
.markdown-rendered .md-code-wrap pre {
  margin: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 12px 14px;
  overflow-x: auto;
}
.markdown-rendered pre {
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  padding: 12px 14px;
  overflow-x: auto;
  margin: 0.9em 0;
}
.markdown-rendered pre code {
  background: none;
  padding: 0;
}

.markdown-rendered a.internal-link {
  color: var(--link-color);
  text-decoration: none;
}
.markdown-rendered a.internal-link:hover {
  color: var(--link-color-hover);
  text-decoration: underline;
}
.markdown-rendered a.internal-link.is-unresolved {
  color: var(--link-unresolved-color);
  opacity: var(--link-unresolved-opacity);
  text-decoration-style: dashed;
}
.markdown-rendered a:not(.internal-link):not(.md-tag) {
  color: var(--link-color);
}
.markdown-rendered a.md-tag {
  display: inline-block;
  background: var(--tag-background);
  color: var(--tag-color);
  border-radius: var(--radius-m);
  padding: 1px 8px;
  font-size: 0.85em;
  text-decoration: none;
  line-height: 1.5;
}
.markdown-rendered a.md-tag:hover {
  background: var(--tag-background-hover);
}
.markdown-rendered mark.md-mark {
  background: var(--cm-mark-bg);
  color: inherit;
  border-radius: var(--radius-s);
  padding: 0 3px;
}
.markdown-rendered img {
  max-width: 100%;
  border-radius: var(--radius-s);
}
.markdown-rendered .md-img-missing {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px dashed var(--background-modifier-border-hover);
  border-radius: var(--radius-m);
  background: var(--background-secondary);
  color: var(--text-faint);
  font-size: 0.85em;
  padding: 10px 14px;
  margin: 0.3em 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}
.markdown-rendered hr {
  border: none;
  border-top: 1px solid var(--hr-color);
  margin: 1.8em 0;
}
.markdown-rendered table {
  border-collapse: collapse;
  margin: 0.9em 0;
}
.markdown-rendered th,
.markdown-rendered td {
  border: 1px solid var(--background-modifier-border);
  padding: 6px 12px;
}
.markdown-rendered th { background: var(--background-secondary); }
.markdown-rendered input.md-task {
  margin-right: 6px;
  accent-color: var(--interactive-accent);
  cursor: pointer;
  vertical-align: middle;
}

/* ---------- 嵌入块 ---------- */
.markdown-rendered .emd-embed {
  margin: 0.6em 0;
}
.markdown-rendered .emd-embed .emd-embed-head {
  border-left: 3px solid var(--text-accent);
  padding-left: 8px;
  font-size: 0.85em;
  margin-bottom: 2px;
}
.markdown-rendered .emd-embed .emd-embed-body {
  border-left: 3px solid var(--background-modifier-border);
  padding: 0.2em 0 0.2em 12px;
  font-size: 0.95em;
}
.markdown-rendered .emd-embed-missing {
  border: 1px dashed var(--background-modifier-border-hover);
  border-radius: var(--radius-m);
  color: var(--text-faint);
  padding: 6px 10px;
  font-size: 0.85em;
}
</style>
