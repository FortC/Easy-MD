<template>
  <transition name="emd-fade">
    <div v-if="ui.searchOpen" class="emd-modal-bg" @click.self="close">
      <div class="emd-modal sp-modal">
        <div class="sp-tabs">
          <button
            class="sp-tab"
            :class="{ 'is-active': mode === 'file' }"
            @click="switchMode('file')"
          >
            {{ t("sp.file") }}
          </button>
          <button
            class="sp-tab"
            :class="{ 'is-active': mode === 'content' }"
            @click="switchMode('content')"
          >
            {{ t("sp.content") }}
          </button>
          <button
            class="sp-tab"
            :class="{ 'is-active': mode === 'command' }"
            @click="switchMode('command')"
          >
            {{ t("sp.command") }}
          </button>
        </div>
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          class="sp-input"
          :placeholder="placeholder"
          @keydown.down.prevent="move(1)"
          @keydown.up.prevent="move(-1)"
          @keydown.enter.prevent="chooseSelected"
          @keydown.esc.prevent="close"
        />
        <div class="sp-results">
          <!-- 文件快速打开 -->
          <template v-if="mode === 'file'">
            <div
              v-for="(h, i) in fileHits"
              :key="h.path"
              class="sp-item"
              :class="{ 'is-selected': i === selected }"
              @mousemove="selected = i"
              @click="openFile(h.path)"
            >
              <Icon name="file-text" :size="14" />
              <span class="sp-title">{{ h.title }}</span>
              <span class="sp-sub">{{ h.path }}</span>
            </div>
            <div v-if="fileHits.length === 0" class="sp-empty">
              {{ query.trim() ? t("sp.none") : t("sp.fileHint") }}
            </div>
          </template>

          <!-- 全文搜索 -->
          <template v-else-if="mode === 'content'">
            <div
              v-for="(h, i) in contentHits"
              :key="h.path + ':' + h.line_no + ':' + i"
              class="sp-item sp-item-content"
              :class="{ 'is-selected': i === selected }"
              @mousemove="selected = i"
              @click="openContent(h)"
            >
              <div class="sp-line1">
                <Icon name="file-text" :size="14" />
                <span class="sp-title">{{ h.title }}</span>
                <span class="sp-ln">:{{ h.line_no }}</span>
              </div>
              <div class="sp-text">{{ h.text }}</div>
            </div>
            <div v-if="searched && contentHits.length === 0" class="sp-empty">
              {{ t("sp.none") }}
            </div>
            <div v-if="!searched" class="sp-empty">
              {{ t("sp.contentHint") }}
            </div>
          </template>

          <!-- 命令面板（Ctrl+Shift+P / F1） -->
          <template v-else>
            <div
              v-for="(c, i) in filteredCommands"
              :key="c.id"
              class="sp-item"
              :class="{ 'is-selected': i === selected }"
              @mousemove="selected = i"
              @click="runCommand(c)"
            >
              <Icon :name="c.icon" :size="14" />
              <span class="sp-title">{{ c.label }}</span>
              <span v-if="c.shortcut" class="sp-kbd">{{ c.shortcut }}</span>
            </div>
            <div v-if="filteredCommands.length === 0" class="sp-empty">
              {{ t("sp.none") }}
            </div>
          </template>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import Icon from "../common/Icon.vue";
import { useUiStore } from "../../stores/ui";
import { useEditorStore } from "../../stores/editor";
import { useSettingsStore } from "../../stores/settings";
import { useNotesIndexStore } from "../../stores/notesIndex";
import { useUpdaterStore } from "../../stores/updater";
import { openDailyNote } from "../../lib/actions";
import { exportHtml, exportMarkdown, exportPdf } from "../../lib/export";
import { t } from "../../i18n";
import { api } from "../../ipc/tauri";

const ui = useUiStore();
const editor = useEditorStore();
const settings = useSettingsStore();
const indexStore = useNotesIndexStore();
const updater = useUpdaterStore();

const query = ref("");
const mode = ref<"file" | "content" | "command">("file");
const selected = ref(0);
const searched = ref(false);
const inputRef = ref<HTMLInputElement>();

const fileHits = ref<{ path: string; title: string; aliases: string[] }[]>([]);
const contentHits = ref<{ path: string; title: string; line_no: number; text: string }[]>([]);

interface CmdItem {
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

const commands = computed<CmdItem[]>(() => [
  { id: "new-note", label: t("cmd.newNote"), icon: "file-plus", shortcut: "Ctrl+N", run: () => ui.openNewNote() },
  { id: "daily", label: t("cmd.dailyNote"), icon: "calendar-days", shortcut: "Ctrl+D", run: () => openDailyNote() },
  { id: "find", label: t("cmd.find"), icon: "search", shortcut: "Ctrl+F", run: () => ui.openFind(false) },
  { id: "replace", label: t("cmd.replace"), icon: "sliders", shortcut: "Ctrl+H", run: () => ui.openFind(true) },
  { id: "goto", label: t("cmd.gotoLine"), icon: "hash", shortcut: "Ctrl+Shift+G", run: () => { ui.gotoLineOpen = true; } },
  { id: "mode", label: t("cmd.cycleMode"), icon: "type", shortcut: "Ctrl+E", run: () => editor.cycleMode() },
  { id: "focus", label: t("cmd.focusMode"), icon: "maximize-2", shortcut: "F11", run: () => ui.toggleFocusMode() },
  { id: "left", label: t("cmd.leftSidebar"), icon: "panel-left", shortcut: "Ctrl+\\", run: () => ui.toggleLeftSidebar() },
  { id: "right", label: t("cmd.rightSidebar"), icon: "panel-right", shortcut: "Ctrl+Shift+R", run: () => ui.toggleRightSidebar() },
  {
    id: "linenums",
    label: t("cmd.lineNumbers"),
    icon: "hash",
    run: () => {
      settings.data.show_line_numbers = !settings.data.show_line_numbers;
      void settings.persist();
    },
  },
  {
    id: "wrap",
    label: t("cmd.wordWrap"),
    icon: "wrap-text",
    shortcut: "Alt+Z",
    run: () => {
      settings.data.word_wrap = !settings.data.word_wrap;
      void settings.persist();
    },
  },
  {
    id: "fmtbar",
    label: t("cmd.formatBar"),
    icon: "type",
    run: () => {
      settings.data.show_format_bar = !settings.data.show_format_bar;
      void settings.persist();
    },
  },
  {
    id: "mono",
    label: t("cmd.monoFont"),
    icon: "code",
    run: () => {
      settings.data.editor_font_mono = !settings.data.editor_font_mono;
      void settings.persist();
    },
  },
  { id: "theme", label: t("cmd.theme"), icon: settings.data.theme === "dark" ? "sun" : "moon", run: () => settings.toggleTheme() },
  { id: "reopen", label: t("cmd.reopenTab"), icon: "rotate-ccw", shortcut: "Ctrl+Shift+T", run: () => editor.reopenClosedTab() },
  { id: "closetab", label: t("cmd.closeTab"), icon: "x", shortcut: "Ctrl+W", run: () => editor.activePath && editor.closeTab(editor.activePath) },
  { id: "saveall", label: t("cmd.saveAll"), icon: "check", shortcut: "Ctrl+Shift+S", run: () => editor.saveAll() },
  { id: "exp-md", label: t("cmd.expMd"), icon: "download", run: () => exportMarkdown() },
  { id: "exp-html", label: t("cmd.expHtml"), icon: "download", run: () => exportHtml() },
  { id: "exp-pdf", label: t("cmd.expPdf"), icon: "download", run: () => exportPdf() },
  { id: "graph", label: t("cmd.graph"), icon: "share-2", shortcut: "Ctrl+G", run: () => { ui.view = "graph"; } },
  { id: "cal", label: t("cmd.calendar"), icon: "calendar-days", run: () => { ui.view = "calendar"; } },
  { id: "settings", label: t("cmd.settings"), icon: "settings", shortcut: "Ctrl+,", run: () => ui.openSettings("general") },
  {
    id: "check-update",
    label: t("cmd.checkUpdate"),
    icon: "download",
    run: () => {
      ui.openSettings("about");
      void updater.check(false);
    },
  },
  { id: "rebuild", label: t("cmd.rebuildIndex"), icon: "refresh-cw", run: () => void indexStore.rebuild() },
]);

const filteredCommands = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return commands.value;
  return commands.value.filter(
    (c) =>
      c.label.toLowerCase().includes(q) ||
      c.id.includes(q) ||
      (c.shortcut && c.shortcut.toLowerCase().includes(q)),
  );
});

const placeholder = computed(() => {
  if (mode.value === "file") return t("sp.filePh");
  if (mode.value === "content") return t("sp.contentPh");
  return t("sp.cmdPh");
});

const activeCount = computed(() => {
  if (mode.value === "file") return fileHits.value.length;
  if (mode.value === "content") return contentHits.value.length;
  return filteredCommands.value.length;
});

function populateDefaultFiles() {
  // 空搜索词时展示最近修改的笔记列表，类似 VS Code / Obsidian 的 Ctrl+P 体验
  fileHits.value = [...indexStore.notes]
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 30)
    .map((n) => ({ path: n.path, title: n.title, aliases: n.aliases }));
}

// 关键修复：SearchPalette 常驻挂载，每次打开必须同步 ui.searchMode 并聚焦输入框
watch(
  () => [ui.searchOpen, ui.searchMode] as const,
  async ([open, nextMode]) => {
    if (!open) return;
    mode.value = nextMode;
    query.value = "";
    selected.value = 0;
    searched.value = false;
    contentHits.value = [];
    if (nextMode === "file") populateDefaultFiles();
    else fileHits.value = [];
    await nextTick();
    inputRef.value?.focus();
    inputRef.value?.select();
  },
);

let timer: ReturnType<typeof setTimeout> | null = null;
watch(query, (q) => {
  selected.value = 0;
  if (mode.value === "command") return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void doSearch(q), 120);
});

async function doSearch(q: string) {
  selected.value = 0;
  if (!q.trim()) {
    searched.value = false;
    contentHits.value = [];
    if (mode.value === "file") populateDefaultFiles();
    return;
  }
  if (mode.value === "file") {
    fileHits.value = await api.searchFiles(q);
  } else if (mode.value === "content") {
    contentHits.value = await api.searchContent(q);
  }
  searched.value = true;
}

function switchMode(m: "file" | "content" | "command") {
  mode.value = m;
  ui.searchMode = m;
  query.value = "";
  selected.value = 0;
  searched.value = false;
  contentHits.value = [];
  if (m === "file") populateDefaultFiles();
  else fileHits.value = [];
  nextTick(() => inputRef.value?.focus());
}

function move(delta: number) {
  const n = activeCount.value;
  if (!n) return;
  selected.value = (selected.value + delta + n) % n;
}

async function chooseSelected() {
  if (mode.value === "file") {
    const h = fileHits.value[selected.value];
    if (h) await openFile(h.path);
  } else if (mode.value === "content") {
    const h = contentHits.value[selected.value];
    if (h) await openContent(h);
  } else {
    const c = filteredCommands.value[selected.value];
    if (c) await runCommand(c);
  }
}

async function openFile(path: string) {
  close();
  ui.view = "editor";
  await editor.openNote(path);
}

async function openContent(h: { path: string; line_no: number }) {
  close();
  ui.view = "editor";
  await editor.openNote(h.path, { line: h.line_no - 1 });
}

async function runCommand(c: CmdItem) {
  close();
  await c.run();
}

function close() {
  ui.searchOpen = false;
}
</script>

<style scoped>
.sp-modal {
  width: 620px;
  margin-top: -15vh;
}
.sp-tabs {
  display: flex;
  gap: 4px;
  padding: 10px 12px 0;
}
.sp-tab {
  padding: 5px 12px;
  border-radius: var(--radius-s);
  color: var(--text-muted);
  transition: background var(--anim-fast), color var(--anim-fast);
}
.sp-tab:hover {
  background: var(--background-modifier-hover);
}
.sp-tab.is-active {
  background: var(--background-modifier-active-hover);
  color: var(--text-normal);
}
.sp-input {
  margin: 10px 12px;
  width: calc(100% - 24px);
}
.sp-results {
  flex: 1;
  overflow-y: auto;
  padding: 4px 8px 10px;
  min-height: 120px;
  max-height: 52vh;
}
.sp-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--radius-s);
  cursor: pointer;
}
.sp-item.is-selected {
  background: var(--background-modifier-active-hover);
}
.sp-item-content {
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
}
.sp-line1 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sp-title {
  color: var(--text-normal);
}
.sp-sub,
.sp-ln {
  color: var(--text-faint);
  font-size: var(--font-ui-smaller);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sp-sub {
  flex: 1;
}
.sp-kbd {
  margin-left: auto;
  font-size: 10px;
  font-family: var(--font-mono);
  padding: 1px 6px;
  border-radius: var(--radius-s);
  border: 1px solid var(--background-modifier-border);
  color: var(--text-faint);
  white-space: nowrap;
}
.sp-text {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  padding-left: 22px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sp-empty {
  color: var(--text-faint);
  text-align: center;
  padding: 24px 8px;
}
</style>
