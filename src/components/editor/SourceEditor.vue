<template>
  <div ref="wrapEl" class="se-wrap" @wheel="onWheel">
    <div ref="host" class="cm-host" />
    <!-- 选中文本时浮动的 AI 入口 -->
    <button
      v-show="aiBtn.visible"
      class="se-ai-btn"
      :style="{ left: aiBtn.x + 'px', top: aiBtn.y + 'px' }"
      :title="t('se.askAi')"
      @mousedown.prevent
      @click="askAi"
    >
      AI
    </button>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { Compartment, EditorState, Prec, RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  EditorView,
  Decoration,
  type DecorationSet,
  ViewPlugin,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  crosshairCursor,
  dropCursor,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  moveLineUp,
  moveLineDown,
  copyLineDown,
  deleteLine,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentUnit,
} from "@codemirror/language";
import {
  search,
  highlightSelectionMatches,
  SearchQuery,
  setSearchQuery,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  selectNextOccurrence,
} from "@codemirror/search";
import { tags } from "@lezer/highlight";
import { useEditorStore, isMarkdownFile } from "../../stores/editor";
import { useNotesIndexStore } from "../../stores/notesIndex";
import { useSettingsStore } from "../../stores/settings";
import { useUiStore } from "../../stores/ui";
import { useAiStore } from "../../stores/ai";
import { resolveTarget } from "../../lib/markdown/links";
import { t, tf } from "../../i18n";
import { clamp01, isScrollSyncLocked, lockScrollSync } from "../../lib/scrollSync";

const host = ref<HTMLElement>();
const wrapEl = ref<HTMLElement>();
const editor = useEditorStore();
const indexStore = useNotesIndexStore();
const settings = useSettingsStore();
const ui = useUiStore();
const aiStore = useAiStore();

let view: EditorView | null = null;
let syncing = false; // 区分"编辑器输入"与"外部写入"
let currentDocPath = "";

// ---- 动态 Compartment（切换行号/换行/字体/语言时不销毁编辑器、不丢撤销栈） ----
const lineNumComp = new Compartment();
const wrapComp = new Compartment();
const fontComp = new Compartment();
const tabComp = new Compartment();
const langComp = new Compartment();

// ---- Obsidian 双主题语义语法高亮（替代在暗色下不可读的 defaultHighlightStyle） ----
const obsidianHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: "var(--cm-heading)", fontWeight: "700", fontSize: "1.42em" },
  { tag: tags.heading2, color: "var(--cm-heading)", fontWeight: "700", fontSize: "1.26em" },
  { tag: tags.heading3, color: "var(--cm-heading)", fontWeight: "650", fontSize: "1.14em" },
  {
    tag: [tags.heading4, tags.heading5, tags.heading6],
    color: "var(--cm-heading)",
    fontWeight: "600",
    fontSize: "1.04em",
  },
  { tag: tags.strong, fontWeight: "700", color: "var(--text-normal)" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--text-normal)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  { tag: tags.quote, color: "var(--cm-quote)", fontStyle: "italic" },
  { tag: [tags.link, tags.url], color: "var(--link-color)", textDecoration: "underline" },
  { tag: tags.monospace, fontFamily: "var(--font-mono)", color: "var(--code-normal)" },
  { tag: [tags.processingInstruction, tags.punctuation, tags.separator], color: "var(--cm-punct)" },
  { tag: tags.keyword, color: "var(--cm-keyword)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--cm-string)" },
  { tag: tags.comment, color: "var(--cm-comment)", fontStyle: "italic" },
  { tag: [tags.number, tags.bool, tags.atom], color: "var(--cm-number)" },
  { tag: [tags.meta, tags.attributeName, tags.propertyName, tags.tagName], color: "var(--cm-meta)" },
  { tag: [tags.typeName, tags.className], color: "var(--cm-number)" },
]);

function langExtFor(path: string): Extension {
  const l = path.toLowerCase();
  if (!l || isMarkdownFile(l)) return markdown();
  return [];
}

/** 非 Markdown 代码文件按需异步加载对应语言高亮，保持 Markdown 启动极致轻量 */
async function loadExtraLanguageIfNeeded(path: string) {
  const l = path.toLowerCase();
  if (!l || isMarkdownFile(l)) return;
  let ext: Extension | null = null;
  if (l.endsWith(".ts") || l.endsWith(".tsx")) {
    const mod = await import("@codemirror/lang-javascript");
    ext = mod.javascript({ typescript: true, jsx: l.endsWith(".tsx") });
  } else if (
    l.endsWith(".js") ||
    l.endsWith(".mjs") ||
    l.endsWith(".cjs") ||
    l.endsWith(".jsx") ||
    l.endsWith(".json")
  ) {
    const mod = await import("@codemirror/lang-javascript");
    ext = mod.javascript({ jsx: l.endsWith(".jsx") });
  } else if (
    l.endsWith(".html") ||
    l.endsWith(".htm") ||
    l.endsWith(".xml") ||
    l.endsWith(".svg") ||
    l.endsWith(".vue")
  ) {
    const mod = await import("@codemirror/lang-html");
    ext = mod.html();
  } else if (l.endsWith(".css") || l.endsWith(".scss") || l.endsWith(".less")) {
    const mod = await import("@codemirror/lang-css");
    ext = mod.css();
  }
  if (ext && view && currentDocPath === path) {
    view.dispatch({ effects: langComp.reconfigure(ext) });
  }
}

function lineNumExt(): Extension {
  return settings.data.show_line_numbers
    ? [
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter({
          openText: "▾",
          closedText: "▸",
        }),
      ]
    : [];
}

function wrapExt(): Extension {
  return settings.data.word_wrap ? EditorView.lineWrapping : [];
}

function fontExt(): Extension {
  return EditorView.theme({
    ".cm-scroller": {
      fontFamily: settings.data.editor_font_mono ? "var(--font-mono)" : "var(--font-text)",
    },
  });
}

function tabExt(): Extension {
  const n = settings.data.tab_size === 4 ? 4 : 2;
  return [EditorState.tabSize.of(n), indentUnit.of(" ".repeat(n))];
}

// ---------- 选中浮动 AI 按钮 ----------
const aiBtn = reactive({ visible: false, x: 0, y: 0, text: "" });

function updateAiButton() {
  const v = view;
  if (!v || !wrapEl.value) return;
  const sel = v.state.selection.main;
  const text = v.state.sliceDoc(sel.from, sel.to);
  if (sel.empty || !text.trim()) {
    aiBtn.visible = false;
    return;
  }
  aiBtn.text = text;
  const coords = v.coordsAtPos(sel.head);
  const rect = wrapEl.value.getBoundingClientRect();
  if (!coords) {
    aiBtn.visible = false;
    return;
  }
  aiBtn.x = Math.min(Math.max(coords.left - rect.left, 8), (rect.width || 400) - 60);
  aiBtn.y = Math.max(coords.top - rect.top - 32, 6);
  aiBtn.visible = true;
}

function askAi() {
  aiBtn.visible = false;
  aiStore.openWith(aiBtn.text);
}

// ---------- Ctrl+滚轮缩放（Notepad++ 经典） ----------
function onWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  if (e.deltaY < 0) editor.zoomIn();
  else if (e.deltaY > 0) editor.zoomOut();
}

// ---------- 格式动作（由头部工具栏或快捷键触发） ----------
function runAction(key: string) {
  const v = view;
  if (!v) return;
  const map: Record<string, () => void> = {
    h1: () => toggleHeading(v, 1),
    h2: () => toggleHeading(v, 2),
    h3: () => toggleHeading(v, 3),
    h4: () => toggleHeading(v, 4),
    h5: () => toggleHeading(v, 5),
    h6: () => toggleHeading(v, 6),
    bold: () => wrapSel(v, "**"),
    italic: () => wrapSel(v, "*"),
    strike: () => wrapSel(v, "~~"),
    icode: () => wrapSel(v, "`"),
    codeblock: () => insertCodeBlock(v),
    mark: () => wrapSel(v, "==", "==", t("se.phMark")),
    link: () => insertLink(v, false),
    wikilink: () => wrapSel(v, "[[", "]]", t("se.phNote")),
    image: () => insertLink(v, true),
    ul: () => toggleLinePrefix(v, "- "),
    ol: () => toggleLinePrefix(v, "1. "),
    task: () => toggleLinePrefix(v, "- [ ] "),
    quote: () => toggleLinePrefix(v, "> "),
    table: () => insertBlock(v, t("se.table")),
    hr: () => insertBlock(v, "---"),
    taskdone: () => toggleTaskDone(v),
    indent: () => indentLines(v, 1),
    outdent: () => indentLines(v, -1),
    clearfmt: () => clearFormat(v),
  };
  map[key]?.();
  v.focus();
}

function onFormatEvent(e: Event) {
  runAction((e as CustomEvent<string>).detail);
}

function onInsertText(e: Event) {
  const v = view;
  if (!v) return;
  const text = (e as CustomEvent<string>).detail;
  const sel = v.state.selection.main;
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
    effects: EditorView.scrollIntoView(sel.from + text.length),
  });
  v.focus();
}

/** AI 结果替换当前选区 */
function onReplaceSelection(e: Event) {
  const v = view;
  if (!v) return;
  const text = (e as CustomEvent<string>).detail;
  const sel = v.state.selection.main;
  const from = sel.from;
  const to = sel.empty ? sel.from : sel.to;
  v.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    effects: EditorView.scrollIntoView(from + text.length),
  });
  v.focus();
}

/** 智能列表 / 引用回车续行（Typora / Obsidian 体验） */
function smartMarkdownEnter(v: EditorView): boolean {
  if (!isMarkdownFile(editor.activePath)) return false;
  const { state } = v;
  if (state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.from);
  // 仅在光标位于行尾附近或前缀之后时处理
  const textBefore = line.text.slice(0, sel.from - line.from);
  const textAfter = line.text.slice(sel.from - line.from);

  // 1) 任务列表：- [ ] / - [x] / * [ ]
  let m = /^(\s*)([-*+])\s+\[([ xX])\]\s(.*)$/.exec(textBefore);
  if (m) {
    if (!m[4].trim() && !textAfter.trim()) {
      // 空列表项再按回车 → 清除前缀
      v.dispatch({ changes: { from: line.from, to: line.to, insert: "" } });
      return true;
    }
    const nextPrefix = `\n${m[1]}${m[2]} [ ] `;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextPrefix },
      selection: { anchor: sel.from + nextPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 2) 无序列表：- / * / +
  m = /^(\s*)([-*+])\s(.*)$/.exec(textBefore);
  if (m) {
    if (!m[3].trim() && !textAfter.trim()) {
      v.dispatch({ changes: { from: line.from, to: line.to, insert: "" } });
      return true;
    }
    const nextPrefix = `\n${m[1]}${m[2]} `;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextPrefix },
      selection: { anchor: sel.from + nextPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 3) 有序列表：1. → 2.
  m = /^(\s*)(\d+)\.\s(.*)$/.exec(textBefore);
  if (m) {
    if (!m[3].trim() && !textAfter.trim()) {
      v.dispatch({ changes: { from: line.from, to: line.to, insert: "" } });
      return true;
    }
    const nextNum = Number(m[2]) + 1;
    const nextPrefix = `\n${m[1]}${nextNum}. `;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextPrefix },
      selection: { anchor: sel.from + nextPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 4) 引用块：>
  m = /^(\s*(?:>\s*)+)(.*)$/.exec(textBefore);
  if (m) {
    if (!m[2].trim() && !textAfter.trim()) {
      v.dispatch({ changes: { from: line.from, to: line.to, insert: "" } });
      return true;
    }
    const prefix = m[1].endsWith(" ") ? m[1] : `${m[1]} `;
    const nextPrefix = `\n${prefix}`;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextPrefix },
      selection: { anchor: sel.from + nextPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  return false;
}

/** 围栏代码块插入 */
function insertCodeBlock(v: EditorView) {
  const { state } = v;
  const sel = state.selection.main;
  const selected = state.sliceDoc(sel.from, sel.to);
  const atLineStart = state.doc.lineAt(sel.from).from === sel.from;
  const lead = atLineStart ? "" : "\n";
  if (selected) {
    const insert = `${lead}\`\`\`\n${selected}\n\`\`\`\n`;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + lead.length + 3 },
    });
  } else {
    const insert = `${lead}\`\`\`\n\n\`\`\`\n`;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + lead.length + 3 },
    });
  }
}

/** 任务行勾选切换：- [ ] ↔ - [x] */
function toggleTaskDone(v: EditorView) {
  const { state } = v;
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from).number;
  const last = state.doc.lineAt(sel.to).number;
  const changes: { from: number; to?: number; insert: string }[] = [];
  const re = /^(\s*(?:[-*+]|\d+\.)\s+\[)( |x|X)(\])/;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    const m = re.exec(line.text);
    if (m) {
      const from = line.from + m[1].length;
      changes.push({ from, to: from + 1, insert: m[2] === " " ? "x" : " " });
    }
  }
  if (changes.length === 0) {
    changes.push({ from: state.doc.line(first).from, insert: "- [x] " });
  }
  v.dispatch({ changes });
}

/** 缩进 / 减少 缩进（遵循设置中的缩进宽度） */
function indentLines(v: EditorView, dir: 1 | -1) {
  const { state } = v;
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from).number;
  const last = state.doc.lineAt(sel.to).number;
  const step = settings.data.tab_size === 4 ? "    " : "  ";
  const changes: { from: number; to?: number; insert: string }[] = [];
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    if (dir === 1) {
      changes.push({ from: line.from, insert: step });
    } else if (line.text.startsWith(step)) {
      changes.push({ from: line.from, to: line.from + step.length, insert: "" });
    } else if (line.text.startsWith("  ")) {
      changes.push({ from: line.from, to: line.from + 2, insert: "" });
    } else if (line.text.startsWith(" ") || line.text.startsWith("\t")) {
      changes.push({ from: line.from, to: line.from + 1, insert: "" });
    }
  }
  v.dispatch({ changes });
}

/** 清除选区内常见 markdown 标记 */
function clearFormat(v: EditorView) {
  const { state } = v;
  const sel = state.selection.main;
  let text = state.sliceDoc(sel.from, sel.to);
  text = text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "");
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
  });
}

/** 选区包裹/解包（再次点击取消） */
function wrapSel(v: EditorView, before: string, after = before, placeholder = t("se.phText")) {
  const { state } = v;
  const sel = state.selection.main;
  const selected = state.sliceDoc(sel.from, sel.to);
  const hasEmpty = selected.length === 0;
  const text = hasEmpty ? placeholder : selected;

  const beforeCtx = state.sliceDoc(Math.max(0, sel.from - before.length), sel.from);
  const afterCtx = state.sliceDoc(sel.to, Math.min(state.doc.length, sel.to + after.length));
  if (beforeCtx === before && afterCtx === after && !hasEmpty) {
    v.dispatch({
      changes: [
        { from: sel.from - before.length, to: sel.from, insert: "" },
        { from: sel.to, to: sel.to + after.length, insert: "" },
      ],
      selection: { anchor: sel.from - before.length },
    });
    return;
  }
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert: before + text + after },
    selection: {
      anchor: sel.from + before.length,
      head: sel.from + before.length + text.length,
    },
  });
}

/** 链接/图片：插入后选中占位文字，直接输入替换 */
function insertLink(v: EditorView, isImage: boolean) {
  const { state } = v;
  const sel = state.selection.main;
  const selected = state.sliceDoc(sel.from, sel.to);
  const alt = selected || (isImage ? t("se.phAlt") : t("se.phLink"));
  const url = isImage ? t("se.phImg") : "https://";
  const insert = `${isImage ? "!" : ""}[${alt}](${url})`;
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + (isImage ? 2 : 1), head: sel.from + (isImage ? 2 : 1) + alt.length },
  });
}

/** 行前缀切换：全部已带则去掉，否则加上 */
function toggleLinePrefix(v: EditorView, prefix: string) {
  const { state } = v;
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from).number;
  const last = state.doc.lineAt(sel.to).number;
  const changes: { from: number; to?: number; insert: string }[] = [];
  let allHave = true;
  for (let n = first; n <= last; n++) {
    if (!state.doc.line(n).text.startsWith(prefix)) allHave = false;
  }
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    if (allHave) {
      changes.push({ from: line.from, to: line.from + prefix.length, insert: "" });
    } else if (!line.text.startsWith(prefix)) {
      changes.push({ from: line.from, insert: prefix });
    }
  }
  v.dispatch({ changes });
}

/** 标题切换：其它级别替换为该级别，相同则取消 */
function toggleHeading(v: EditorView, level: number) {
  const prefix = "#".repeat(level) + " ";
  const { state } = v;
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from).number;
  const last = state.doc.lineAt(sel.to).number;
  const changes: { from: number; to?: number; insert: string }[] = [];
  const re = /^#{1,6} /;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    const m = re.exec(line.text);
    if (m && m[0] === prefix) {
      changes.push({ from: line.from, to: line.from + prefix.length, insert: "" });
    } else if (m) {
      changes.push({ from: line.from, to: line.from + m[0].length, insert: prefix });
    } else {
      changes.push({ from: line.from, insert: prefix });
    }
  }
  v.dispatch({ changes });
}

/** 块级插入（表格/分隔线）：保证前后空行 */
function insertBlock(v: EditorView, text: string) {
  const { state } = v;
  const sel = state.selection.main;
  const atLineStart = state.doc.lineAt(sel.from).from === sel.from;
  const prefix = atLineStart ? "" : "\n\n";
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert: prefix + text + "\n" },
    selection: { anchor: sel.from + prefix.length + text.length + 1 },
  });
}

// ---- [[ ]] / #tag / ==高亮== 高亮 ----
const reMark = /!?\[\[[^\[\]\n]+\]\]|#[\p{L}\p{N}_][\p{L}\p{N}_/-]*|==[^=\n]+==/gu;

function buildDeco(v: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  if (!isMarkdownFile(editor.activePath)) return b.finish();
  for (const { from, to } of v.visibleRanges) {
    const text = v.state.doc.sliceString(from, to);
    let m: RegExpExecArray | null;
    reMark.lastIndex = 0;
    while ((m = reMark.exec(text))) {
      const s = from + m.index;
      const tok = m[0];
      let deco: Decoration;
      if (tok.startsWith("![[")) deco = Decoration.mark({ class: "cm-embed-mark" });
      else if (tok.startsWith("[[")) deco = Decoration.mark({ class: "cm-wikilink" });
      else if (tok.startsWith("==")) deco = Decoration.mark({ class: "cm-mark" });
      else deco = Decoration.mark({ class: "cm-mdtag" });
      b.add(s, s + tok.length, deco);
    }
  }
  return b.finish();
}

const markPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(v: EditorView) {
      this.decorations = buildDeco(v);
    }
    update(u: { docChanged: boolean; viewportChanged: boolean; view: EditorView }) {
      if (u.docChanged || u.viewportChanged) this.decorations = buildDeco(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---- 补全：[[ 笔记名 / # 标签 ----
function noteCompletion(ctx: CompletionContext) {
  if (!isMarkdownFile(editor.activePath)) return null;
  const before = ctx.state.doc.sliceString(Math.max(0, ctx.pos - 2), ctx.pos);
  if (before !== "[[") return null;
  return {
    from: ctx.pos,
    options: indexStore.linkSuggestions.map((s) => ({
      label: s.label,
      apply: s.label + "]]",
      detail: s.path,
      type: "text",
    })),
    validFor: /^[^\[\]]*$/,
  };
}

function tagCompletion(ctx: CompletionContext) {
  if (!isMarkdownFile(editor.activePath)) return null;
  const word = ctx.matchBefore(/#[\p{L}\p{N}_/-]+/u);
  if (!word) return null;
  if (word.from === word.to && !ctx.explicit) return null;
  return {
    from: word.from,
    options: indexStore.tags.map((tg) => ({
      label: "#" + tg.tag,
      detail: tf("se.nNotes", { n: tg.count }),
      type: "text",
    })),
    validFor: /^#[\p{L}\p{N}_/-]*$/u,
  };
}

/** 选区文本粘贴 URL 自动变成 [文本](url) + Ctrl+Click 跳转链接 */
const domHandlers = EditorView.domEventHandlers({
  paste(ev, v) {
    if (!isMarkdownFile(editor.activePath)) return false;
    const sel = v.state.selection.main;
    if (sel.empty) return false;
    const clip = ev.clipboardData?.getData("text/plain")?.trim() || "";
    if (!/^https?:\/\/\S+$/i.test(clip)) return false;
    const selected = v.state.sliceDoc(sel.from, sel.to);
    if (!selected || selected.includes("\n")) return false;
    ev.preventDefault();
    const inserted = `[${selected}](${clip})`;
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert: inserted },
      selection: { anchor: sel.from + inserted.length },
    });
    return true;
  },
  mousedown(ev, v) {
    if (!(ev.ctrlKey || ev.metaKey) || ev.button !== 0) return false;
    const pos = v.posAtCoords({ x: ev.clientX, y: ev.clientY });
    if (pos == null) return false;
    const line = v.state.doc.lineAt(pos);
    const col = pos - line.from;
    const text = line.text;

    // 1) 检查是否点在 [[wikilink]] 上
    const wikiRe = /\[\[([^\[\]\n]+)\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = wikiRe.exec(text))) {
      if (col >= m.index && col <= m.index + m[0].length) {
        ev.preventDefault();
        const inner = m[1].split("|")[0].trim();
        const [target, sub] = inner.split("#");
        const res = resolveTarget(target.trim(), indexStore.notes);
        if (res.path) {
          void editor.openNote(res.path, sub ? { anchor: sub } : null);
        } else if (target.trim() && confirm(t("pv.createConfirm").replace("{name}", target.trim()))) {
          void import("../../stores/vault").then((mod) => mod.useVaultStore().newNote(null, target.trim()));
        }
        return true;
      }
    }

    // 2) 检查是否点在 https:// URL 上
    const urlRe = /https?:\/\/[^\s)>\]]+/g;
    while ((m = urlRe.exec(text))) {
      if (col >= m.index && col <= m.index + m[0].length) {
        ev.preventDefault();
        window.open(m[0], "_blank");
        return true;
      }
    }
    return false;
  },
});

function reportCursor(v: EditorView) {
  const sel = v.state.selection.main;
  const line = v.state.doc.lineAt(sel.head);
  const col = sel.head - line.from + 1;
  const selLen = Math.abs(sel.to - sel.from);
  const selLines =
    selLen > 0
      ? v.state.doc.lineAt(sel.to).number - v.state.doc.lineAt(sel.from).number + 1
      : 0;
  editor.setCursorInfo(line.number, col, selLen, selLines);
}

/** 唤起自定义查找/替换浮条，若当前有单行选区自动填入搜索框 */
function triggerFind(withReplace: boolean): boolean {
  const v = view;
  let initial = "";
  if (v) {
    const sel = v.state.selection.main;
    if (!sel.empty) {
      const s = v.state.sliceDoc(sel.from, sel.to);
      if (!s.includes("\n") && s.length <= 120) initial = s;
    }
  }
  ui.openFind(withReplace);
  window.dispatchEvent(
    new CustomEvent("emd-find-open", { detail: { replace: withReplace, initial } }),
  );
  return true;
}

// ---- 文档内查找/替换引擎（桥接 FindReplaceBar.vue） ----
let activeQuery: SearchQuery | null = null;

function emitFindStats(v: EditorView, q: SearchQuery | null) {
  if (!q || !q.search) {
    window.dispatchEvent(new CustomEvent("emd-find-stats", { detail: { total: 0, current: 0, error: false } }));
    return;
  }
  if (!q.valid) {
    window.dispatchEvent(new CustomEvent("emd-find-stats", { detail: { total: 0, current: 0, error: true } }));
    return;
  }
  const cursor = q.getCursor(v.state.doc);
  const sel = v.state.selection.main;
  let total = 0;
  let current = 0;
  let item = cursor.next();
  while (!item.done) {
    total++;
    if (item.value.from === sel.from && item.value.to === sel.to) {
      current = total;
    } else if (current === 0 && item.value.from >= sel.from) {
      current = total;
    }
    if (total >= 5000) break; // 大文件安全上限
    item = cursor.next();
  }
  window.dispatchEvent(new CustomEvent("emd-find-stats", { detail: { total, current, error: false } }));
}

function onFindQuery(e: Event) {
  const v = view;
  if (!v) return;
  const d = (e as CustomEvent<{
    search: string;
    replace: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    regexp: boolean;
    jump?: boolean;
  }>).detail;
  const q = new SearchQuery({
    search: d.search,
    replace: d.replace,
    caseSensitive: d.caseSensitive,
    wholeWord: d.wholeWord,
    regexp: d.regexp,
  });
  activeQuery = q;
  v.dispatch({ effects: setSearchQuery.of(q) });
  if (d.jump && d.search && q.valid) {
    // 若当前选区本身已经匹配则保持原位，否则跳到最近匹配
    const sel = v.state.selection.main;
    const cur = q.getCursor(v.state.doc, sel.from);
    const first = cur.next();
    if (!first.done) {
      v.dispatch({
        selection: { anchor: first.value.from, head: first.value.to },
        effects: EditorView.scrollIntoView(first.value.from, { y: "center" }),
      });
    } else {
      findNext(v);
    }
  }
  emitFindStats(v, q);
}

function onFindNav(e: Event) {
  const v = view;
  if (!v) return;
  const dir = (e as CustomEvent<"next" | "prev">).detail;
  if (dir === "next") findNext(v);
  else findPrevious(v);
  emitFindStats(v, activeQuery);
}

function onFindReplace(e: Event) {
  const v = view;
  if (!v) return;
  const mode = (e as CustomEvent<"one" | "all">).detail;
  if (mode === "all") replaceAll(v);
  else replaceNext(v);
  emitFindStats(v, activeQuery);
}

function onFindClear() {
  const v = view;
  activeQuery = null;
  if (!v) return;
  v.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
  v.focus();
}

function makeState(): EditorState {
  const tab = editor.activeTab;
  const doc = editor.content;
  const initialPos = tab ? Math.min(Math.max(0, tab.cursorPos), doc.length) : 0;
  currentDocPath = editor.activePath;

  return EditorState.create({
    doc,
    selection: { anchor: initialPos },
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      history(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      bracketMatching(),
      closeBrackets(),
      highlightSelectionMatches({ minSelectionLength: 2, highlightWordAroundCursor: false }),
      search({ top: true }),
      lineNumComp.of(lineNumExt()),
      wrapComp.of(wrapExt()),
      fontComp.of(fontExt()),
      tabComp.of(tabExt()),
      langComp.of(langExtFor(editor.activePath)),
      syntaxHighlighting(obsidianHighlight),
      markPlugin,
      domHandlers,
      autocompletion({
        override: [
          (ctx: CompletionContext): CompletionResult | null =>
            noteCompletion(ctx) ?? tagCompletion(ctx),
        ],
      }),
      // 高优先级快捷键（智能回车 + 查找替换 + Notepad++/MD 常用快捷键）
      Prec.highest(
        keymap.of([
          { key: "Enter", run: smartMarkdownEnter },
          { key: "Mod-f", run: () => triggerFind(false) },
          { key: "Mod-h", run: () => triggerFind(true) },
          { key: "Mod-b", run: (v) => (wrapSel(v, "**"), true) },
          { key: "Mod-i", run: (v) => (wrapSel(v, "*"), true) },
          { key: "Mod-k", run: (v) => (insertLink(v, false), true) },
          { key: "Mod-Shift-x", run: (v) => (wrapSel(v, "~~"), true) },
          { key: "Mod-Shift-h", run: (v) => (wrapSel(v, "==", "==", t("se.phMark")), true) },
          { key: "Mod-`", run: (v) => (wrapSel(v, "`"), true) },
          { key: "Mod-Shift-c", run: (v) => (insertCodeBlock(v), true) },
          { key: "Mod-1", run: (v) => (toggleHeading(v, 1), true) },
          { key: "Mod-2", run: (v) => (toggleHeading(v, 2), true) },
          { key: "Mod-3", run: (v) => (toggleHeading(v, 3), true) },
          { key: "Mod-4", run: (v) => (toggleHeading(v, 4), true) },
          { key: "Mod-5", run: (v) => (toggleHeading(v, 5), true) },
          { key: "Mod-6", run: (v) => (toggleHeading(v, 6), true) },
          { key: "Alt-ArrowUp", run: moveLineUp },
          { key: "Alt-ArrowDown", run: moveLineDown },
          { key: "Shift-Alt-ArrowDown", run: copyLineDown },
          { key: "Mod-Shift-d", run: copyLineDown },
          { key: "Mod-Shift-k", run: deleteLine },
          { key: "Mod-Shift-l", run: selectNextOccurrence },
        ]),
      ),
      keymap.of([
        indentWithTab,
        ...closeBracketsKeymap,
        ...foldKeymap,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.theme({
        "&": { height: "100%", fontSize: "var(--font-text-size)" },
        ".cm-scroller": {
          lineHeight: "1.65",
          padding: "12px 12px 45vh 8px",
        },
        ".cm-content": { caretColor: "var(--interactive-accent)" },
        "&.cm-focused": { outline: "none" },
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !syncing) {
          syncing = true;
          editor.setContent(u.state.doc.toString());
          syncing = false;
          if (activeQuery) emitFindStats(u.view, activeQuery);
        }
        if (u.selectionSet || u.docChanged) {
          updateAiButton();
          reportCursor(u.view);
          if (currentDocPath) {
            editor.setTabViewState(
              currentDocPath,
              u.state.selection.main.head,
              u.view.scrollDOM.scrollTop,
            );
          }
        }
      }),
    ],
  });
}

/** 定位到某行（0 基，可选列 0 基）并滚动到可视区 */
function gotoLine(detail: number | { line: number; col?: number }) {
  if (!view) return;
  const lineIdx = typeof detail === "number" ? detail : detail.line;
  const colIdx = typeof detail === "number" ? 0 : (detail.col ?? 0);
  const clampedLine = Math.min(Math.max(1, lineIdx + 1), view.state.doc.lines);
  const l = view.state.doc.line(clampedLine);
  const pos = Math.min(l.from + Math.max(0, colIdx), l.to);
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}

// ---- 分屏滚动同步：编辑器侧 ----
function onEditorScroll() {
  const v = view;
  if (!v) return;
  if (currentDocPath) {
    editor.setTabViewState(currentDocPath, v.state.selection.main.head, v.scrollDOM.scrollTop);
  }
  if (isScrollSyncLocked() || editor.mode !== "split") return;
  const b = v.lineBlockAtHeight(v.scrollDOM.scrollTop);
  const line = v.state.doc.lineAt(b.from);
  const frac = clamp01((v.scrollDOM.scrollTop - b.top) / (b.height || 1));
  window.dispatchEvent(
    new CustomEvent("emd-scroll-source", { detail: { line: line.number - 1, frac } }),
  );
}

function onScrollToLine(e: Event) {
  const v = view;
  if (!v) return;
  const { line } = (e as CustomEvent<{ line: number }>).detail;
  const doc = v.state.doc;
  const li = Math.max(0, Math.min(doc.lines - 1, Math.floor(line)));
  const f = clamp01(line - li);
  const b1 = v.lineBlockAt(doc.line(li + 1).from);
  const b2 = v.lineBlockAt(doc.line(Math.min(doc.lines, li + 2)).from);
  lockScrollSync();
  v.scrollDOM.scrollTop = b1.top + f * (b2.top - b1.top);
}

function restoreScrollForActiveTab() {
  const v = view;
  const tab = editor.activeTab;
  if (!v || !tab) return;
  if (tab.scrollTop > 0) {
    requestAnimationFrame(() => {
      if (view && editor.activePath === tab.path) {
        view.scrollDOM.scrollTop = tab.scrollTop;
      }
    });
  }
}

onMounted(() => {
  if (!host.value) return;
  view = new EditorView({ parent: host.value, state: makeState() });
  void loadExtraLanguageIfNeeded(editor.activePath);
  reportCursor(view);
  restoreScrollForActiveTab();
  view.scrollDOM.addEventListener("scroll", onEditorScroll);

  const ro = new ResizeObserver(() => view?.requestMeasure());
  ro.observe(host.value);
  onUnmounted(() => ro.disconnect());

  const onGoto = (e: Event) => gotoLine((e as CustomEvent<number | { line: number; col?: number }>).detail);
  window.addEventListener("emd-goto-line", onGoto);
  window.addEventListener("emd-scroll-to-line", onScrollToLine);
  window.addEventListener("emd-scroll-preview", onScrollToLine);
  window.addEventListener("emd-format", onFormatEvent);
  window.addEventListener("emd-insert-text", onInsertText);
  window.addEventListener("emd-replace-selection", onReplaceSelection);
  window.addEventListener("emd-find-query", onFindQuery);
  window.addEventListener("emd-find-nav", onFindNav);
  window.addEventListener("emd-find-replace", onFindReplace);
  window.addEventListener("emd-find-clear", onFindClear);
  onUnmounted(() => {
    view?.scrollDOM.removeEventListener("scroll", onEditorScroll);
    window.removeEventListener("emd-goto-line", onGoto);
    window.removeEventListener("emd-scroll-to-line", onScrollToLine);
    window.removeEventListener("emd-scroll-preview", onScrollToLine);
    window.removeEventListener("emd-format", onFormatEvent);
    window.removeEventListener("emd-insert-text", onInsertText);
    window.removeEventListener("emd-replace-selection", onReplaceSelection);
    window.removeEventListener("emd-find-query", onFindQuery);
    window.removeEventListener("emd-find-nav", onFindNav);
    window.removeEventListener("emd-find-replace", onFindReplace);
    window.removeEventListener("emd-find-clear", onFindClear);
  });
});

// 实时响应编辑器偏好设置变化（零重建、保留撤销历史）
watch(
  () => settings.data.show_line_numbers,
  () => view?.dispatch({ effects: lineNumComp.reconfigure(lineNumExt()) }),
);
watch(
  () => settings.data.word_wrap,
  () => view?.dispatch({ effects: wrapComp.reconfigure(wrapExt()) }),
);
watch(
  () => settings.data.editor_font_mono,
  () => view?.dispatch({ effects: fontComp.reconfigure(fontExt()) }),
);
watch(
  () => settings.data.tab_size,
  () => view?.dispatch({ effects: tabComp.reconfigure(tabExt()) }),
);

// 切到分屏时，把预览对齐到编辑器当前可视位置
watch(
  () => editor.mode,
  (m) => {
    if (m === "split") setTimeout(onEditorScroll, 80);
  },
);

onUnmounted(() => {
  if (view && currentDocPath) {
    editor.setTabViewState(currentDocPath, view.state.selection.main.head, view.scrollDOM.scrollTop);
  }
  view?.destroy();
  view = null;
});

// 切换文件 / 标签 → 重建文档并恢复该标签的光标与滚动位置
watch(
  () => editor.openToken,
  () => {
    if (!view) return;
    if (currentDocPath && currentDocPath !== editor.activePath) {
      editor.setTabViewState(currentDocPath, view.state.selection.main.head, view.scrollDOM.scrollTop);
    }
    view.setState(makeState());
    void loadExtraLanguageIfNeeded(editor.activePath);
    reportCursor(view);
    if (activeQuery) {
      view.dispatch({ effects: setSearchQuery.of(activeQuery) });
      emitFindStats(view, activeQuery);
    }
    const jump = editor.pendingJump;
    if (jump?.line !== undefined) {
      editor.pendingJump = jump.anchor ? { anchor: jump.anchor } : null;
      gotoLine(jump.line);
    } else {
      restoreScrollForActiveTab();
    }
  },
);

// 外部写入（属性面板 / 复选框勾选 / 热重载）→ 同步到编辑器并尽量保持光标位置
watch(
  () => editor.content,
  (c) => {
    if (!view || syncing) return;
    if (view.state.doc.toString() !== c) {
      const prevHead = Math.min(view.state.selection.main.head, c.length);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: c },
        selection: { anchor: prevHead },
      });
    }
  },
);
</script>

<style scoped>
.se-wrap {
  position: relative;
  height: 100%;
  width: 100%;
  min-height: 0;
}
.se-ai-btn {
  position: absolute;
  z-index: 30;
  height: 22px;
  padding: 0 9px;
  border-radius: var(--radius-m);
  background: var(--interactive-accent);
  color: var(--text-on-accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  box-shadow: var(--shadow-l1);
}
.se-ai-btn:hover {
  background: var(--interactive-accent-hover);
}
</style>

<style>
.cm-host {
  height: 100%;
  width: 100%;
  min-height: 0;
  overflow: hidden;
}
.cm-host .cm-editor {
  height: 100%;
}
.cm-host .cm-scroller {
  overflow-y: auto;
  background: var(--background-primary);
  color: var(--text-normal);
}
.cm-host .cm-gutters {
  background: var(--background-primary);
  color: var(--cm-gutter-fg);
  border-right: 1px solid var(--background-modifier-border);
  font-family: var(--font-mono);
  font-size: 0.8em;
  user-select: none;
  padding-right: 4px;
}
.cm-host .cm-lineNumbers .cm-gutterElement {
  min-width: 34px;
  padding: 0 6px 0 8px;
}
.cm-host .cm-foldGutter .cm-gutterElement {
  padding: 0 3px;
  color: var(--text-faint);
  cursor: pointer;
}
.cm-host .cm-foldGutter .cm-gutterElement:hover {
  color: var(--text-normal);
}
.cm-host .cm-activeLineGutter {
  background: var(--background-primary-alt);
  color: var(--cm-gutter-active-fg);
}
.cm-host .cm-activeLine {
  background: var(--background-primary-alt);
}
/* 匹配高亮（查找匹配 + Notepad++ 风格选中词高亮） */
.cm-host .cm-searchMatch {
  background: var(--cm-match-bg);
  border-radius: 2px;
}
.cm-host .cm-searchMatch-selected {
  background: var(--cm-match-active-bg);
  outline: 1px solid var(--interactive-accent);
  border-radius: 2px;
}
.cm-host .cm-selectionMatch {
  background: var(--cm-sel-match-bg);
  border-radius: 2px;
}
.cm-host .cm-matchingBracket {
  background: var(--interactive-accent-hover-alt);
  color: var(--text-normal);
  border-radius: 2px;
}
/* wikilink / embed / tag / mark 着色（Obsidian 风格） */
.cm-wikilink {
  color: var(--link-color);
}
.cm-embed-mark {
  color: var(--text-accent);
}
.cm-mdtag {
  color: var(--tag-color);
  background: var(--tag-background);
  border-radius: var(--radius-s);
  padding: 0 2px;
}
.cm-mark {
  background: var(--cm-mark-bg);
  border-radius: var(--radius-s);
  padding: 0 2px;
}
.cm-host .cm-selectionBackground,
.cm-host .cm-content ::selection {
  background: var(--selection-background) !important;
}
.cm-host .cm-cursor {
  border-left-color: var(--interactive-accent);
}
.cm-host .cm-tooltip-autocomplete {
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  box-shadow: var(--shadow-l1);
}
.cm-host .cm-tooltip-autocomplete > ul {
  font-family: var(--font-ui);
  max-height: 240px;
}
.cm-host .cm-tooltip-autocomplete ul li[aria-selected] {
  background: var(--background-modifier-active-hover);
  color: var(--text-normal);
}
</style>
