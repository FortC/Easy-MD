import { defineStore } from "pinia";
import type { LeftTab, MainView, RightTab } from "../types";

export const useUiStore = defineStore("ui", {
  state: () => ({
    view: "editor" as MainView,
    leftVisible: true,
    leftTab: "notes" as LeftTab,
    rightVisible: true,
    rightTab: "outline" as RightTab,
    /** 专注模式（隐藏左右侧栏，提供无干扰编辑体验） */
    focusMode: false,
    _preFocusLeft: true,
    _preFocusRight: true,
    searchOpen: false,
    searchMode: "file" as "file" | "content" | "command",
    /** 文档内查找/替换浮条 */
    findOpen: false,
    findReplaceOpen: false,
    /** 跳转到指定行弹窗 */
    gotoLineOpen: false,
    settingsOpen: false,
    settingsTab: "general" as string,
    /** 新建笔记对话框 */
    newNoteOpen: false,
    newNoteFolder: null as string | null,
    /** 当前打开的 canvas 文件（相对路径） */
    canvasPath: "",
    /** 当前打开的图谱："" = 全库引用图谱（自动），否则 .graph 相对路径 */
    graphPath: "",
    /** 文件树排序：name = 按名称 | mtime = 按最近修改 */
    fileSort: "name" as "name" | "mtime",
    /** 文件树多选集合（替代旧 window 事件，避免组件卸载泄漏） */
    multiSelected: new Set<string>(),
  }),
  actions: {
    reset() {
      this.view = "editor";
      this.leftTab = "notes";
      this.rightTab = "outline";
      this.focusMode = false;
      this.searchOpen = false;
      this.findOpen = false;
      this.findReplaceOpen = false;
      this.gotoLineOpen = false;
      this.settingsOpen = false;
      this.newNoteOpen = false;
      this.canvasPath = "";
      this.graphPath = "";
      this.multiSelected = new Set();
    },
    openSearch(mode: "file" | "content" | "command") {
      this.searchMode = mode;
      this.searchOpen = true;
    },
    openFind(withReplace = false) {
      this.findOpen = true;
      this.findReplaceOpen = withReplace;
    },
    closeFind() {
      this.findOpen = false;
      this.findReplaceOpen = false;
    },
    openNewNote(folder: string | null = null) {
      this.newNoteFolder = folder;
      this.newNoteOpen = true;
    },
    openSettings(tab = "general") {
      this.settingsTab = tab;
      this.settingsOpen = true;
    },
    toggleLeftSidebar() {
      if (this.focusMode) this.focusMode = false;
      this.leftVisible = !this.leftVisible;
    },
    toggleRightSidebar() {
      if (this.focusMode) this.focusMode = false;
      this.rightVisible = !this.rightVisible;
    },
    toggleFocusMode() {
      if (!this.focusMode) {
        this._preFocusLeft = this.leftVisible;
        this._preFocusRight = this.rightVisible;
        this.leftVisible = false;
        this.rightVisible = false;
        this.focusMode = true;
      } else {
        this.leftVisible = this._preFocusLeft;
        this.rightVisible = this._preFocusRight;
        this.focusMode = false;
      }
    },
    toggleMultiSelect(path: string) {
      const next = new Set(this.multiSelected);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      this.multiSelected = next;
    },
    clearMultiSelect() {
      if (this.multiSelected.size > 0) this.multiSelected = new Set();
    },
  },
});
