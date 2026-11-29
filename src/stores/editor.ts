import { defineStore } from "pinia";
import { api } from "../ipc/tauri";
import type { EditMode } from "../types";

export interface EditorTab {
  path: string;
  /** 内部统一使用 LF（\n）供 CodeMirror 编辑，写盘时按 eol 还原 */
  content: string;
  savedContent: string;
  encoding: string;
  eol: "LF" | "CRLF";
  pinned: boolean;
  cursorPos: number;
  scrollTop: number;
  saving: boolean;
  saveError: string | null;
  externallyModified: boolean;
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** 记录我们最近写入磁盘的内容快照，避免文件监听器把自己的保存误报为外部修改 */
const lastWrittenDisk = new Map<string, { content: string; at: number }>();

function clearTabTimers(path: string) {
  const s = saveTimers.get(path);
  if (s) {
    clearTimeout(s);
    saveTimers.delete(path);
  }
  const r = retryTimers.get(path);
  if (r) {
    clearTimeout(r);
    retryTimers.delete(path);
  }
}

function normalizeLf(text: string): string {
  return text.includes("\r\n") ? text.replace(/\r\n/g, "\n") : text;
}

function applyEol(lfText: string, eol: "LF" | "CRLF"): string {
  return eol === "CRLF" ? lfText.replace(/\n/g, "\r\n") : lfText;
}

export function isMarkdownFile(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

function countStats(text: string): { words: number; chars: number; lines: number } {
  if (!text) return { words: 0, chars: 0, lines: 1 };
  let lines = 1;
  let cjk = 0;
  let latinWords = 0;
  let inWord = false;
  let chars = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      lines++;
      inWord = false;
      continue;
    }
    if (code === 13) continue;
    chars++;
    // CJK Unified Ideographs
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
      cjk++;
      inWord = false;
    } else if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95
    ) {
      if (!inWord) {
        latinWords++;
        inWord = true;
      }
    } else {
      inWord = false;
    }
  }
  return { words: cjk + latinWords, chars, lines };
}

/** 多标签页编辑器状态与自动保存引擎 */
export const useEditorStore = defineStore("editor", {
  state: () => ({
    tabs: [] as EditorTab[],
    /** 最近关闭的文件路径栈（供 Ctrl+Shift+T 恢复） */
    closedTabs: [] as string[],
    activePath: "" as string,
    mode: "split" as EditMode,
    /** 打开普通文本/代码文件时临时切源码，切回 md 时恢复此模式 */
    lastMdMode: "split" as EditMode,
    /** 每次切换/打开笔记递增，供编辑器组件感知"切换文档" */
    openToken: 0,
    /** 打开后定位目标（0 基行号 / 标题锚点） */
    pendingJump: null as { line?: number; anchor?: string } | null,
    /** 实时光标与选区信息（由 CodeMirror 更新） */
    cursorLine: 1,
    cursorCol: 1,
    selectionLen: 0,
    selectionLines: 0,
    /** 编辑器局部缩放百分比（60 - 200，Ctrl+滚轮 / Ctrl+=/-） */
    zoom: 100,
  }),
  getters: {
    activeTab: (s): EditorTab | null => s.tabs.find((t) => t.path === s.activePath) ?? null,
    isOpen: (s) => s.activePath !== "" && s.tabs.some((t) => t.path === s.activePath),
    content(): string {
      return this.activeTab?.content ?? "";
    },
    savedContent(): string {
      return this.activeTab?.savedContent ?? "";
    },
    encoding(): string {
      return this.activeTab?.encoding ?? "";
    },
    eol(): "LF" | "CRLF" {
      return this.activeTab?.eol ?? "LF";
    },
    saving(): boolean {
      return this.activeTab?.saving ?? false;
    },
    saveError(): string | null {
      return this.activeTab?.saveError ?? null;
    },
    externallyModified(): boolean {
      return this.activeTab?.externallyModified ?? false;
    },
    isMarkdown(): boolean {
      return this.activePath ? isMarkdownFile(this.activePath) : true;
    },
    isDirty(): boolean {
      const tab = this.activeTab;
      return tab ? tab.content !== tab.savedContent : false;
    },
    hasAnyDirty: (s) => s.tabs.some((t) => t.content !== t.savedContent),
    stats(): { words: number; chars: number; lines: number } {
      return countStats(this.content);
    },
    wordCount(): number {
      return this.stats.words;
    },
    charCount(): number {
      return this.stats.chars;
    },
    lineCount(): number {
      return this.stats.lines;
    },
    readingMinutes(): number {
      const w = this.stats.words;
      return w === 0 ? 0 : Math.max(1, Math.ceil(w / 300));
    },
  },
  actions: {
    isTabDirty(path: string): boolean {
      const t = this.tabs.find((x) => x.path === path);
      return t ? t.content !== t.savedContent : false;
    },

    async openNote(path: string, jump: { line?: number; anchor?: string } | null = null) {
      if (!path) return;
      const existing = this.tabs.find((t) => t.path === path);
      if (existing) {
        this.activateTab(path, jump);
        return;
      }

      const meta = await api.readTextFileMeta(path);
      const lf = normalizeLf(meta.content);
      const tab: EditorTab = {
        path,
        content: lf,
        savedContent: lf,
        encoding: meta.encoding || "UTF-8",
        eol: meta.eol === "CRLF" ? "CRLF" : "LF",
        pinned: false,
        cursorPos: 0,
        scrollTop: 0,
        saving: false,
        saveError: null,
        externallyModified: false,
      };
      // 如果打开时已经由其它异步调用插入过，避免重复
      const idx = this.tabs.findIndex((t) => t.path === path);
      if (idx >= 0) {
        this.tabs[idx] = tab;
      } else {
        this.tabs.push(tab);
      }
      // 从最近关闭栈移除
      this.closedTabs = this.closedTabs.filter((p) => p !== path);
      this.activateTab(path, jump);
    },

    activateTab(path: string, jump: { line?: number; anchor?: string } | null = null) {
      const tab = this.tabs.find((t) => t.path === path);
      if (!tab) return;
      const wasMd = this.activePath ? isMarkdownFile(this.activePath) : true;
      const nextMd = isMarkdownFile(path);
      const samePath = this.activePath === path;

      if (wasMd && !nextMd) {
        this.lastMdMode = this.mode;
        this.mode = "source";
      } else if (!wasMd && nextMd) {
        this.mode = this.lastMdMode;
      } else if (!nextMd && this.mode !== "source") {
        this.mode = "source";
      }

      this.activePath = path;
      this.pendingJump = jump;
      if (!samePath) {
        this.cursorLine = 1;
        this.cursorCol = 1;
        this.selectionLen = 0;
        this.selectionLines = 0;
        this.openToken++;
      } else if (jump) {
        if (jump.line !== undefined) {
          window.dispatchEvent(new CustomEvent("emd-goto-line", { detail: jump.line }));
        }
        if (jump.anchor) {
          window.dispatchEvent(new CustomEvent("emd-goto-anchor", { detail: jump.anchor }));
        }
        this.pendingJump = null;
      }
    },

    async closeTab(path: string, discard = false) {
      const idx = this.tabs.findIndex((t) => t.path === path);
      if (idx < 0) return;
      if (!discard && this.isTabDirty(path)) {
        await this.saveTab(path);
      }
      clearTabTimers(path);
      this.tabs.splice(idx, 1);
      if (!discard) {
        this.closedTabs = [path, ...this.closedTabs.filter((p) => p !== path)].slice(0, 20);
      }
      if (this.activePath === path) {
        const next = this.tabs[idx] ?? this.tabs[idx - 1] ?? null;
        if (next) {
          this.activateTab(next.path);
        } else {
          this.activePath = "";
          this.pendingJump = null;
          this.openToken++;
        }
      }
    },

    async closeOtherTabs(keepPath: string) {
      const toClose = this.tabs.filter((t) => t.path !== keepPath && !t.pinned).map((t) => t.path);
      for (const p of toClose) {
        await this.closeTab(p);
      }
    },

    async closeTabsToRight(path: string) {
      const idx = this.tabs.findIndex((t) => t.path === path);
      if (idx < 0) return;
      const toClose = this.tabs.slice(idx + 1).filter((t) => !t.pinned).map((t) => t.path);
      for (const p of toClose) {
        await this.closeTab(p);
      }
    },

    async closeAllTabs() {
      const toClose = this.tabs.filter((t) => !t.pinned).map((t) => t.path);
      for (const p of toClose) {
        await this.closeTab(p);
      }
    },

    async reopenClosedTab() {
      while (this.closedTabs.length > 0) {
        const path = this.closedTabs.shift()!;
        try {
          if (await api.pathExists(path)) {
            await this.openNote(path);
            return;
          }
        } catch {
          /* 继续尝试下一条 */
        }
      }
    },

    togglePinTab(path: string) {
      const idx = this.tabs.findIndex((t) => t.path === path);
      if (idx < 0) return;
      const tab = this.tabs[idx];
      tab.pinned = !tab.pinned;
      // 固定标签保持在左侧
      this.tabs.splice(idx, 1);
      const insertAt = tab.pinned
        ? this.tabs.filter((t) => t.pinned).length
        : this.tabs.filter((t) => t.pinned).length;
      this.tabs.splice(insertAt, 0, tab);
    },

    switchTab(delta: number) {
      const n = this.tabs.length;
      if (n <= 1) return;
      const idx = this.tabs.findIndex((t) => t.path === this.activePath);
      const next = (idx + delta + n) % n;
      this.activateTab(this.tabs[next].path);
    },

    setTabViewState(path: string, cursorPos: number, scrollTop: number) {
      const tab = this.tabs.find((t) => t.path === path);
      if (!tab) return;
      tab.cursorPos = cursorPos;
      tab.scrollTop = scrollTop;
    },

    setCursorInfo(line: number, col: number, selLen: number, selLines: number) {
      this.cursorLine = line;
      this.cursorCol = col;
      this.selectionLen = selLen;
      this.selectionLines = selLines;
    },

    setContent(c: string) {
      const tab = this.activeTab;
      if (!tab) return;
      tab.content = c;
      this.scheduleSave(tab.path);
    },

    /**
     * 插入文本到当前笔记（图片粘贴/模板等异步流程统一入口）。
     * 源码/分屏模式经窗口事件交给 CodeMirror 在光标处插入；若编辑器未挂载
     * 或刚被销毁（切笔记/切模式瞬间），兜底追加到笔记末尾，保证内容不丢。
     */
    insertText(text: string) {
      if (!this.activePath) return;
      const before = this.content;
      window.dispatchEvent(new CustomEvent("emd-insert-text", { detail: text }));
      if (this.content === before) {
        const sep = this.content && !this.content.endsWith("\n") ? "\n" : "";
        this.setContent(this.content + sep + text + "\n");
      }
    },

    scheduleSave(path?: string) {
      const targetPath = path ?? this.activePath;
      if (!targetPath) return;
      const prev = saveTimers.get(targetPath);
      if (prev) clearTimeout(prev);
      saveTimers.set(
        targetPath,
        setTimeout(() => {
          saveTimers.delete(targetPath);
          void this.saveTab(targetPath);
        }, 400),
      );
    },

    async save() {
      if (!this.activePath) return;
      await this.saveTab(this.activePath);
    },

    async saveAll() {
      const dirtyPaths = this.tabs
        .filter((t) => t.content !== t.savedContent)
        .map((t) => t.path);
      for (const p of dirtyPaths) {
        await this.saveTab(p);
      }
    },

    async saveTab(path: string) {
      const tab = this.tabs.find((t) => t.path === path);
      if (!tab || tab.content === tab.savedContent) return;
      // 用写入时刻的内容快照落盘：await 期间若继续输入，不能把新输入误标为已保存
      const snap = tab.content;
      const diskText = applyEol(snap, tab.eol);
      tab.saving = true;
      try {
        lastWrittenDisk.set(path, { content: snap, at: Date.now() });
        if (tab.encoding === "UTF-8 BOM") {
          await api.writeTextFileAs(path, diskText, "utf-8-bom");
        } else if (tab.encoding.startsWith("GB18030")) {
          await api.writeTextFileAs(path, diskText, "gb18030");
        } else {
          await api.writeTextFile(path, diskText);
        }
        tab.saveError = null;
        tab.externallyModified = false;
        if (tab.content === snap) tab.savedContent = snap;
      } catch (e) {
        tab.saveError = String(e);
        console.error("保存失败：", e);
        this.scheduleRetry(path);
      } finally {
        tab.saving = false;
      }
    },

    scheduleRetry(path: string) {
      const prev = retryTimers.get(path);
      if (prev) clearTimeout(prev);
      retryTimers.set(
        path,
        setTimeout(() => {
          retryTimers.delete(path);
          void this.saveTab(path);
        }, 5000),
      );
    },

    /** 切换换行符格式并立即落盘（Notepad++ 风格） */
    async convertEol(target: "LF" | "CRLF") {
      const tab = this.activeTab;
      if (!tab || tab.eol === target) return;
      tab.eol = target;
      const snap = tab.content;
      const diskText = applyEol(snap, target);
      lastWrittenDisk.set(tab.path, { content: snap, at: Date.now() });
      if (tab.encoding === "UTF-8 BOM") {
        await api.writeTextFileAs(tab.path, diskText, "utf-8-bom");
      } else if (tab.encoding.startsWith("GB18030")) {
        await api.writeTextFileAs(tab.path, diskText, "gb18030");
      } else {
        await api.writeTextFile(tab.path, diskText);
      }
      if (tab.content === snap) tab.savedContent = snap;
    },

    /** 转换文件编码并立即落盘 */
    async convertEncoding(target: "utf-8" | "utf-8-bom" | "gb18030") {
      const tab = this.activeTab;
      if (!tab) return;
      const snap = tab.content;
      const diskText = applyEol(snap, tab.eol);
      lastWrittenDisk.set(tab.path, { content: snap, at: Date.now() });
      await api.writeTextFileAs(tab.path, diskText, target);
      const meta = await api.readTextFileMeta(tab.path);
      const lf = normalizeLf(meta.content);
      tab.content = lf;
      tab.savedContent = lf;
      tab.encoding = meta.encoding;
      tab.eol = meta.eol === "CRLF" ? "CRLF" : "LF";
      tab.externallyModified = false;
      this.openToken++;
    },

    /** 文件监听器通知某路径磁盘已变：干净标签静默热重载，脏标签展示冲突横幅 */
    async onExternalChanged(path: string) {
      const tab = this.tabs.find((t) => t.path === path);
      if (!tab || tab.saving) return;
      try {
        const meta = await api.readTextFileMeta(path);
        const lf = normalizeLf(meta.content);
        const lastW = lastWrittenDisk.get(path);
        if (lastW && lastW.content === lf && Date.now() - lastW.at < 3000) {
          return; // 自己刚保存的内容
        }
        if (lf === tab.content) {
          tab.savedContent = lf;
          tab.encoding = meta.encoding;
          tab.eol = meta.eol === "CRLF" ? "CRLF" : "LF";
          tab.externallyModified = false;
          return;
        }
        if (tab.content === tab.savedContent) {
          // 干净标签：静默热重载（SourceEditor 的 watch 会平滑更新内容）
          tab.content = lf;
          tab.savedContent = lf;
          tab.encoding = meta.encoding;
          tab.eol = meta.eol === "CRLF" ? "CRLF" : "LF";
          tab.externallyModified = false;
        } else {
          // 本地有未保存修改：标记冲突，由用户决定是否覆盖
          tab.externallyModified = true;
        }
      } catch {
        /* 文件可能被外部暂时锁住或已删除 */
      }
    },

    async reloadActiveFromDisk() {
      const tab = this.activeTab;
      if (!tab) return;
      const meta = await api.readTextFileMeta(tab.path);
      const lf = normalizeLf(meta.content);
      tab.content = lf;
      tab.savedContent = lf;
      tab.encoding = meta.encoding;
      tab.eol = meta.eol === "CRLF" ? "CRLF" : "LF";
      tab.externallyModified = false;
      this.openToken++;
    },

    dismissExternalChange() {
      const tab = this.activeTab;
      if (tab) tab.externallyModified = false;
    },

    /** 编辑器局部缩放（Notepad++ 风格 Ctrl+滚轮 / Ctrl+=/-） */
    setZoom(pct: number) {
      const clamped = Math.min(200, Math.max(60, Math.round(pct / 10) * 10));
      this.zoom = clamped;
      document.documentElement.style.setProperty("--editor-zoom", String(clamped / 100));
    },
    zoomIn() {
      this.setZoom(this.zoom + 10);
    },
    zoomOut() {
      this.setZoom(this.zoom - 10);
    },
    resetZoom() {
      this.setZoom(100);
    },

    cycleMode() {
      if (!this.isMarkdown) return;
      const order: EditMode[] = ["source", "split", "preview"];
      const next = order[(order.indexOf(this.mode) + 1) % order.length];
      this.setMode(next);
    },

    setMode(m: EditMode) {
      if (!this.isMarkdown && m !== "source") return;
      this.mode = m;
      if (this.isMarkdown) this.lastMdMode = m;
    },

    reset() {
      for (const p of Array.from(saveTimers.keys())) clearTabTimers(p);
      this.tabs = [];
      this.closedTabs = [];
      this.activePath = "";
      this.pendingJump = null;
      this.cursorLine = 1;
      this.cursorCol = 1;
      this.selectionLen = 0;
      this.selectionLines = 0;
      this.openToken++;
    },

    /** 笔记被外部重命名后同步标签路径 */
    renameSelf(newPath: string, oldPath?: string) {
      const fromPath = oldPath ?? this.activePath;
      if (!fromPath) return;
      const tab = this.tabs.find((t) => t.path === fromPath);
      if (tab) tab.path = newPath;
      if (this.activePath === fromPath) this.activePath = newPath;
      this.closedTabs = this.closedTabs.map((p) => (p === fromPath ? newPath : p));
    },

    /** 文件被删除后清理对应标签 */
    removePath(path: string) {
      void this.closeTab(path, true);
      this.closedTabs = this.closedTabs.filter((p) => p !== path);
    },
  },
});
