import { defineStore } from "pinia";
import { api } from "../ipc/tauri";
import type { EditMode } from "../types";

/** 当前打开的笔记与编辑模式 */
export const useEditorStore = defineStore("editor", {
  state: () => ({
    activePath: "" as string,
    content: "",
    /** 已保存到磁盘的内容（判断脏状态） */
    savedContent: "",
    mode: "split" as EditMode,
    saving: false,
    /** 保存失败原因（状态栏红字提示，成功后清除；期间 5 秒自动重试） */
    saveError: null as string | null,
    _retryTimer: null as ReturnType<typeof setTimeout> | null,
    /** 每次打开笔记递增，供编辑器组件感知"切换文件" */
    openToken: 0,
    /** 保存后跳转目标：打开后定位到某行/锚点 */
    pendingJump: null as { line?: number; anchor?: string } | null,
    _saveTimer: null as ReturnType<typeof setTimeout> | null,
  }),
  getters: {
    isOpen: (s) => s.activePath !== "",
    isDirty: (s) => s.content !== s.savedContent,
    wordCount: (s) => {
      const text = s.content
        .replace(/[#*`~\[\]()!>-]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) return 0;
      // 中英混排：CJK 字符按字计数，其它按词
      const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
      const words = text
        .replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ")
        .split(/\s+/)
        .filter(Boolean).length;
      return cjk + words;
    },
  },
  actions: {
    async openNote(path: string, jump: { line?: number; anchor?: string } | null = null) {
      this.activePath = path;
      this.content = await api.readTextFile(path);
      this.savedContent = this.content;
      this.pendingJump = jump;
      this.openToken++;
    },
    setContent(c: string) {
      this.content = c;
      this.scheduleSave();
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
    scheduleSave() {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.save(), 400);
    },
    async save() {
      if (!this.activePath || this.content === this.savedContent) return;
      // 用写入时刻的快照落盘：await 期间若继续输入，不能把尚未写盘的新内容
      // 标记为已保存——否则下一个防抖保存会因“无变化”跳过写盘，静默丢字
      const snap = this.content;
      this.saving = true;
      try {
        await api.writeTextFile(this.activePath, snap);
        this.saveError = null;
        // 仅当内容未再变化时才标记已保存；变化部分交给下一个防抖保存
        if (this.content === snap) this.savedContent = snap;
      } catch (e) {
        this.saveError = String(e);
        console.error("保存失败：", e);
        this.scheduleRetry();
      } finally {
        this.saving = false;
      }
    },
    /** 保存失败自愈：文件被杀毒/同步盘短暂锁住时 5 秒后重试（干净状态自动停止） */
    scheduleRetry() {
      if (this._retryTimer) clearTimeout(this._retryTimer);
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        this.save();
      }, 5000);
    },
    cycleMode() {
      const order: EditMode[] = ["source", "split", "preview"];
      const next = order[(order.indexOf(this.mode) + 1) % order.length];
      this.setMode(next);
    },
    setMode(m: EditMode) {
      this.mode = m;
    },
    reset() {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      if (this._retryTimer) clearTimeout(this._retryTimer);
      this.activePath = "";
      this.content = "";
      this.savedContent = "";
      this.saveError = null;
      this.pendingJump = null;
      this.openToken++;
    },
    /** 笔记被外部（重命名/删除）后同步路径 */
    renameSelf(newPath: string) {
      if (this.activePath) this.activePath = newPath;
    },
  },
});
