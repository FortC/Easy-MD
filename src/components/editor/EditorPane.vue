<template>
  <div class="editor-pane">
    <!-- 多标签页栏（Notepad++ / Obsidian 风格） -->
    <TabBar />

    <!-- 头部：标题 + 紧凑图标格式栏（可折叠） + 视图切换 -->
    <div v-if="editor.isOpen" class="ep-header">
      <div class="ep-title" :title="editor.activePath" @click="startRename">
        <Icon :name="editor.isMarkdown ? 'file-text' : 'file-code'" :size="13" class="ep-title-icon" />
        <input
          v-if="renaming"
          ref="renameInput"
          v-model="renameVal"
          class="ep-rename-input"
          @keydown.enter="confirmRename"
          @keydown.esc="cancelRename"
          @blur="confirmRename"
          @click.stop
        />
        <span v-else class="ep-title-text">{{ title }}</span>
        <span v-if="editor.isDirty && !renaming" class="ep-dirty-dot" :title="t('ed.unsaved')" />
        <Icon v-if="!renaming" name="pencil" :size="11" class="ep-rename-hint" :title="t('ed.renameHint')" />
      </div>

      <!-- 格式工具：紧凑 Lucide 图标，悬停看功能与快捷键；支持一键隐藏 -->
      <div
        v-if="editor.isMarkdown && editor.mode !== 'preview' && settings.data.show_format_bar"
        class="ep-format"
      >
        <template v-for="b in formatBar" :key="b.key">
          <div v-if="b.key.startsWith('d:')" class="ep-f-sep" />
          <button
            v-else
            class="ep-f-btn"
            :title="b.title"
            @mousedown.prevent
            @click="runFormat(b.key)"
          >
            <Icon :name="b.icon!" :size="14" />
          </button>
        </template>
      </div>
      <div v-else class="ep-flex-spacer" />

      <div class="ep-actions">
        <!-- 文档内查找（Notepad++ / VS Code 快捷入口） -->
        <button
          class="ep-ico-btn"
          :class="{ 'is-open': ui.findOpen }"
          :title="t('ed.findBtn')"
          @click="toggleFind"
        >
          <Icon name="search" :size="13" />
        </button>

        <!-- 格式栏显隐开关（纯写作无干扰） -->
        <button
          v-if="editor.isMarkdown && editor.mode !== 'preview'"
          class="ep-ico-btn"
          :class="{ 'is-open': settings.data.show_format_bar }"
          :title="t('ed.toggleFmt')"
          @click="toggleFormatBar"
        >
          <Icon name="type" :size="13" />
        </button>

        <template v-if="editor.isMarkdown">
          <!-- 引用笔记 -->
          <button
            ref="citeBtn"
            class="ep-txt-btn"
            :class="{ 'is-open': citeOpen }"
            :title="t('ed.cite')"
            @pointerdown.stop
            @click="citeOpen = !citeOpen"
          >
            <Icon name="link" :size="12" />
            <span class="ep-btn-lbl">{{ t("ed.citeTxt") }}</span>
          </button>
          <button
            ref="tplBtn"
            class="ep-txt-btn"
            :class="{ 'is-open': tplOpen }"
            :title="t('ed.tpl')"
            @pointerdown.stop
            @click="tplOpen = !tplOpen"
          >
            <Icon name="copy" :size="12" />
            <span class="ep-btn-lbl">{{ t("ed.tplTxt") }}</span>
          </button>
          <button
            ref="tagBtn"
            class="ep-txt-btn"
            :class="{ 'is-open': tagOpen }"
            :title="t('ed.tag')"
            @pointerdown.stop
            @click="tagOpen = !tagOpen"
          >
            <Icon name="tag" :size="12" />
            <span class="ep-btn-lbl">{{ t("ed.tagTxt") }}</span>
          </button>

          <div class="ep-seg">
            <button
              v-for="m in modes"
              :key="m.key"
              class="ep-seg-btn"
              :class="{ 'is-active': editor.mode === m.key }"
              :title="m.title"
              @click="editor.setMode(m.key)"
            >
              {{ m.label }}
            </button>
          </div>
        </template>

        <button
          ref="moreBtn"
          class="ep-ico-btn"
          :class="{ 'is-open': menuOpen }"
          :title="t('ed.moreOps')"
          @pointerdown.stop
          @click="menuOpen = !menuOpen"
        >
          <Icon name="more-horizontal" :size="14" />
        </button>
      </div>

      <!-- 引用笔记下拉 -->
      <DropdownMenu :open="citeOpen" :anchor="citeBtn" align="right" :title="t('ed.cite')" @close="citeOpen = false">
        <div class="ep-cite-box" @pointerdown.stop>
          <input
            ref="citeInput"
            v-model="citeQuery"
            type="text"
            class="ep-cite-input"
            :placeholder="t('ed.citePh')"
            @keydown.down.prevent="moveCite(1)"
            @keydown.up.prevent="moveCite(-1)"
            @keydown.enter.prevent="insertCiteSelected"
            @keydown.esc="citeOpen = false"
          />
          <div class="ep-cite-list">
            <button
              v-for="(s, i) in citeHits"
              :key="s.path + '|' + s.label"
              class="ep-dd-slot-item ep-cite-item"
              :class="{ 'is-selected': i === citeSelected }"
              @mousemove="citeSelected = i"
              @click="insertCite(s)"
            >
              <Icon name="file-text" :size="14" />
              <span class="ep-cite-label">{{ s.label }}</span>
              <span class="ep-cite-path">{{ s.path }}</span>
            </button>
            <div v-if="citeHits.length === 0" class="ep-dd-tip">{{ t("ed.citeEmpty") }}</div>
          </div>
        </div>
      </DropdownMenu>

      <!-- 套用模板下拉 -->
      <DropdownMenu :open="tplOpen" :anchor="tplBtn" align="right" :title="t('ed.tplTitle')" @close="tplOpen = false">
        <div v-if="templates.length === 0" class="ep-dd-tip">
          {{ tf("ed.tplEmpty", { dir: settings.data.templates_dir || "templates" }) }}
        </div>
        <button
          v-for="tp in templates"
          :key="tp.path"
          class="ep-dd-slot-item"
          @click="applyTemplate(tp.path)"
        >
          <Icon name="file-text" :size="14" />
          <span>{{ tp.name }}</span>
        </button>
      </DropdownMenu>

      <!-- 快速加标签下拉 -->
      <DropdownMenu :open="tagOpen" :anchor="tagBtn" align="right" :title="t('ed.tagTitle')" @close="tagOpen = false">
        <div class="ep-tag-box" @pointerdown.stop>
          <input
            v-model="tagInput"
            type="text"
            class="ep-tag-input"
            :placeholder="t('ed.tagPh')"
            @keydown.enter.prevent="addTag"
            @keydown.esc="tagOpen = false"
          />
          <div v-if="indexStore.tags.length" class="ep-tag-sug">
            <button v-for="tg in tagSuggestions" :key="tg.tag" class="ep-tag-chip" @click="quickAddTag(tg.tag)">
              #{{ tg.tag }}
            </button>
          </div>
        </div>
      </DropdownMenu>

      <!-- 更多操作下拉 -->
      <DropdownMenu
        :open="menuOpen"
        :anchor="moreBtn"
        :items="menuItems"
        align="right"
        @select="onMenuSelect"
        @close="menuOpen = false"
      />
    </div>

    <!-- 外部修改冲突提示横幅 -->
    <div v-if="editor.externallyModified" class="ep-ext-banner">
      <Icon name="alert-triangle" :size="14" class="ep-ext-ico" />
      <span class="ep-ext-msg">{{ t("ed.extChanged") }}</span>
      <button class="ep-ext-btn is-primary" @click="editor.reloadActiveFromDisk()">
        {{ t("ed.extReload") }}
      </button>
      <button class="ep-ext-btn" @click="editor.dismissExternalChange()">
        {{ t("ed.extKeep") }}
      </button>
    </div>

    <!-- 主体（支持拖入图片） -->
    <div
      ref="bodyEl"
      class="ep-body"
      :class="`ep-${editor.mode}`"
      @dragover.prevent
      @drop.prevent="onDrop"
    >
      <!-- 文档内查找/替换浮条 & 跳转行弹窗 -->
      <FindReplaceBar />

      <div
        v-if="!editor.isOpen"
        class="ep-empty"
      >
        <Icon name="file-text" :size="38" />
        <p>{{ t("ed.emptyHint") }}</p>
        <div class="ep-empty-actions">
          <button class="emd-btn emd-btn-accent" @click="ui.openNewNote()">
            <Icon name="file-plus" :size="13" /> {{ t("ed.newNote") }}
          </button>
          <button class="emd-btn" @click="ui.openSearch('file')">
            <Icon name="search" :size="13" /> {{ t("sp.file") }} (Ctrl+P)
          </button>
        </div>
        <div class="ep-empty-tips">{{ t("ed.emptyTips") }}</div>
      </div>

      <template v-else>
        <div
          v-if="editor.mode !== 'preview'"
          class="ep-source"
          :style="editor.mode === 'split' ? { width: splitRatio + '%', flex: '0 0 auto' } : {}"
        >
          <SourceEditor />
        </div>
        <div
          v-if="editor.mode === 'split' && editor.isMarkdown"
          class="ep-splitter"
          :title="t('ed.splitter')"
          @pointerdown.stop="startSplitDrag"
          @dblclick="splitRatio = 50"
        />
        <div v-if="editor.mode !== 'source' && editor.isMarkdown" class="ep-preview">
          <PreviewView @jump="onJump" />
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import Icon from "../common/Icon.vue";
import DropdownMenu, { type DropItem } from "../common/DropdownMenu.vue";
import TabBar from "./TabBar.vue";
import FindReplaceBar from "./FindReplaceBar.vue";
import SourceEditor from "./SourceEditor.vue";
import PreviewView from "./PreviewView.vue";
import { useEditorStore } from "../../stores/editor";
import { useUiStore } from "../../stores/ui";
import { useSettingsStore } from "../../stores/settings";
import { useVaultStore } from "../../stores/vault";
import { useNotesIndexStore } from "../../stores/notesIndex";
import { api } from "../../ipc/tauri";
import { exportHtml, exportMarkdown, exportPdf } from "../../lib/export";
import { addTagToContent } from "../../lib/tags";
import { applyTemplateVars, listTemplates } from "../../lib/template";
import { useAiStore } from "../../stores/ai";
import { t, tf } from "../../i18n";

const editor = useEditorStore();
const ui = useUiStore();
const settings = useSettingsStore();
const vault = useVaultStore();
const indexStore = useNotesIndexStore();
const aiStore = useAiStore();
const menuOpen = ref(false);
const moreBtn = ref<HTMLElement>();
const bodyEl = ref<HTMLElement>();
const splitRatio = ref(50);

function toggleFind() {
  if (ui.findOpen) {
    ui.closeFind();
    window.dispatchEvent(new CustomEvent("emd-find-clear"));
  } else {
    ui.openFind(false);
  }
}

function toggleFormatBar() {
  settings.data.show_format_bar = !settings.data.show_format_bar;
  void settings.persist();
}

// ---- 模板下拉 ----
const tplOpen = ref(false);
const tplBtn = ref<HTMLElement>();
const templates = ref<{ name: string; path: string }[]>([]);
watch(tplOpen, async (v) => {
  if (v) templates.value = await listTemplates();
});
async function applyTemplate(path: string) {
  tplOpen.value = false;
  if (!editor.isOpen) return;
  try {
    const raw = await api.readTextFile(path);
    const text = applyTemplateVars(raw, title.value);
    window.dispatchEvent(new CustomEvent("emd-insert-text", { detail: text }));
  } catch (e) {
    alert(`${t("ed.readTplFail")}: ${e}`);
  }
}

// ---- 引用笔记（搜索插入 [[ ]] 双链） ----
const citeOpen = ref(false);
const citeBtn = ref<HTMLElement>();
const citeInput = ref<HTMLInputElement>();
const citeQuery = ref("");
const citeSelected = ref(0);
const citeHits = computed(() => {
  const q = citeQuery.value.trim().toLowerCase();
  const all = indexStore.linkSuggestions;
  const hits = q
    ? all.filter((s) => s.label.toLowerCase().includes(q) || s.path.toLowerCase().includes(q))
    : all;
  return hits.slice(0, 50);
});
watch(citeOpen, (v) => {
  if (v) {
    citeQuery.value = "";
    citeSelected.value = 0;
    nextTick(() => citeInput.value?.focus());
  }
});
function moveCite(d: number) {
  const n = citeHits.value.length;
  if (n === 0) return;
  citeSelected.value = (citeSelected.value + d + n) % n;
}
function insertCiteSelected() {
  const hit = citeHits.value[citeSelected.value];
  if (hit) insertCite(hit);
}
function insertCite(hit: { label: string }) {
  citeOpen.value = false;
  if (!editor.isOpen) return;
  window.dispatchEvent(new CustomEvent("emd-insert-text", { detail: `[[${hit.label}]]` }));
}

// ---- 快速加标签 ----
const tagOpen = ref(false);
const tagBtn = ref<HTMLElement>();
const tagInput = ref("");
const tagSuggestions = computed(() => indexStore.tags.slice(0, 12));
watch(tagOpen, (v) => {
  if (v) {
    nextTick(() => {
      tagInput.value = "";
    });
  }
});
function addTag() {
  const tg = tagInput.value.trim().replace(/^#/, "");
  if (!tg) return;
  quickAddTag(tg);
}
function quickAddTag(tag: string) {
  if (!editor.isOpen) return;
  editor.setContent(addTagToContent(editor.content, tag));
  tagOpen.value = false;
}

// ---- 标题重命名 ----
const renaming = ref(false);
const renameVal = ref("");
const renameInput = ref<HTMLInputElement>();
function startRename() {
  if (!editor.isOpen || renaming.value) return;
  renameVal.value = title.value;
  renaming.value = true;
  nextTick(() => {
    renameInput.value?.focus();
    renameInput.value?.select();
  });
}
function cancelRename() {
  renaming.value = false;
}
async function confirmRename() {
  if (!renaming.value) return;
  const name = renameVal.value.trim();
  renaming.value = false;
  if (!name || name === title.value) return;
  try {
    const oldPath = editor.activePath;
    const newPath = await api.renamePath(oldPath, name);
    editor.renameSelf(newPath, oldPath);
    await vault.refreshParents(newPath);
    await indexStore.rebuild();
  } catch (e) {
    alert(`${t("ed.renameFail")}: ${e}`);
  }
}

const title = computed(() => {
  if (!editor.activePath) return t("ed.notOpen");
  const base = editor.activePath.split("/").pop() || t("ed.noteWord");
  return editor.isMarkdown ? base.replace(/\.(md|markdown)$/i, "") : base;
});

const modes = computed(() => [
  { key: "source" as const, label: t("ed.src"), title: t("ed.mSource") },
  { key: "split" as const, label: t("ed.split"), title: t("ed.mSplit") },
  { key: "preview" as const, label: t("ed.read"), title: t("ed.mPreview") },
]);

// ---------- 紧凑图标格式栏（Lucide SVG + 快捷键提示） ----------
const formatBar = computed(() => [
  { key: "h1", icon: "heading-1", title: `${t("ed.fH1")} (Ctrl+1)` },
  { key: "h2", icon: "heading-2", title: `${t("ed.fH2")} (Ctrl+2)` },
  { key: "h3", icon: "heading-3", title: `${t("ed.fH3")} (Ctrl+3)` },
  { key: "d:1", title: "" },
  { key: "bold", icon: "bold", title: `${t("ed.fBold")} (Ctrl+B)` },
  { key: "italic", icon: "italic", title: `${t("ed.fItalic")} (Ctrl+I)` },
  { key: "strike", icon: "strikethrough", title: `${t("ed.fStrike")} (Ctrl+Shift+X)` },
  { key: "mark", icon: "highlighter", title: `${t("ed.fMark")} (Ctrl+Shift+H)` },
  { key: "icode", icon: "code", title: `${t("ed.fCode")} (Ctrl+\`)` },
  { key: "codeblock", icon: "code-block", title: t("ed.fCodeBlock") },
  { key: "d:2", title: "" },
  { key: "link", icon: "external-link", title: `${t("ed.fLink")} (Ctrl+K)` },
  { key: "image", icon: "image", title: t("ed.fImage") },
  { key: "d:3", title: "" },
  { key: "ul", icon: "list", title: t("ed.fList") },
  { key: "ol", icon: "list-ordered", title: t("ed.fOl") },
  { key: "task", icon: "check-square", title: t("ed.fTask") },
  { key: "taskdone", icon: "list-checks", title: t("ed.fTaskDone") },
  { key: "quote", icon: "quote", title: t("ed.fQuote") },
  { key: "d:4", title: "" },
  { key: "indent", icon: "indent", title: `${t("ed.fIndent")} (Tab)` },
  { key: "outdent", icon: "outdent", title: `${t("ed.fOutdent")} (Shift+Tab)` },
  { key: "table", icon: "table", title: t("ed.fTable") },
  { key: "hr", icon: "minus", title: t("ed.fHr") },
  { key: "clearfmt", icon: "eraser", title: t("ed.fClear") },
]);

function runFormat(key: string) {
  window.dispatchEvent(new CustomEvent("emd-format", { detail: key }));
}

const menuItems = computed<DropItem[]>(() => {
  const items: DropItem[] = [
    { key: "find", label: t("cmd.find"), icon: "search", hint: "Ctrl+F" },
    { key: "replace", label: t("cmd.replace"), icon: "sliders", hint: "Ctrl+H" },
    { key: "goto", label: t("cmd.gotoLine"), icon: "hash", hint: "Ctrl+Shift+G" },
    { key: "sep-ed", label: "", separator: true },
    { key: "aisum", label: t("ed.aiSum"), icon: "play" },
    { key: "aiask", label: t("ed.aiAsk"), icon: "play" },
  ];
  if (editor.isMarkdown) {
    items.push(
      { key: "sep-ai", label: "", separator: true },
      { key: "md", label: t("ed.expMd"), icon: "download", hint: t("ed.keepWiki") },
      { key: "html", label: t("ed.expHtml"), icon: "download", hint: t("ed.singleFile") },
      { key: "pdf", label: t("ed.expPdf"), icon: "download", hint: t("ed.printHint") },
    );
  }
  items.push(
    { key: "sep-view", label: "", separator: true },
    { key: "reveal", label: t("tab.reveal"), icon: "folder-open" },
    { key: "graph", label: t("ed.openGraph"), icon: "share-2", hint: "Ctrl+G" },
    { key: "search", label: t("ed.searchAll"), icon: "search", hint: "Ctrl+Shift+F" },
  );
  return items;
});

async function onMenuSelect(key: string) {
  menuOpen.value = false;
  if (key === "find") {
    ui.openFind(false);
    return;
  }
  if (key === "replace") {
    ui.openFind(true);
    return;
  }
  if (key === "goto") {
    ui.gotoLineOpen = true;
    return;
  }
  if (key === "reveal") {
    if (editor.activePath) {
      try {
        await api.revealInExplorer(editor.activePath);
      } catch (e) {
        alert(String(e));
      }
    }
    return;
  }
  if (key === "aisum") {
    if (!editor.isOpen) return;
    aiStore.openWith("");
    void aiStore.run("summarize");
    return;
  }
  if (key === "aiask") {
    aiStore.openWith("");
    return;
  }
  if (["md", "html", "pdf"].includes(key)) {
    if (editor.isDirty) await editor.save();
    try {
      if (key === "md") await exportMarkdown();
      else if (key === "html") await exportHtml();
      else await exportPdf();
    } catch (e) {
      alert(`${t("ed.exportFail")}: ${e}`);
    }
    return;
  }
  if (key === "graph") {
    if (editor.isDirty) await editor.save();
    ui.view = "graph";
  } else if (key === "search") {
    ui.openSearch("content");
  }
}

/** 分屏分隔条拖拽 */
function startSplitDrag(e: PointerEvent) {
  e.preventDefault();
  const body = bodyEl.value;
  if (!body) return;
  const rect = body.getBoundingClientRect();
  const onMove = (ev: PointerEvent) => {
    const pct = ((ev.clientX - rect.left) / rect.width) * 100;
    splitRatio.value = Math.min(80, Math.max(20, pct));
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    document.body.classList.remove("is-col-resizing");
  };
  document.body.classList.add("is-col-resizing");
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

async function onJump(target: { path?: string; anchor?: string; line?: number }) {
  if (!target.path) return;
  await editor.openNote(target.path, {
    anchor: target.anchor,
    line: target.line,
  });
}

// ---- 拖入图片直接入库并插入 Markdown 语法 ----
async function onDrop(ev: DragEvent) {
  if (!editor.isOpen || !editor.isMarkdown) return;
  const files = ev.dataTransfer?.files;
  if (!files || files.length === 0) return;
  for (const file of Array.from(files)) {
    if (!file.type.startsWith("image/")) continue;
    try {
      const ext = (file.name.split(".").pop() || "png").toLowerCase();
      const buf = await file.arrayBuffer();
      const rel = await api.saveImage(Array.from(new Uint8Array(buf)), ext);
      if (editor.mode === "preview") editor.setMode("split");
      editor.insertText(`![](<${rel}>)`);
    } catch (e) {
      console.error("拖入图片失败：", e);
    }
  }
}

// ---- 图片粘贴：容器层统一处理（capture，任何模式/焦点位置都生效） ----
function onBodyPaste(ev: ClipboardEvent) {
  if (!editor.isOpen || !editor.isMarkdown) return;
  const items = ev.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (!item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    ev.preventDefault();
    ev.stopPropagation();
    const ext = (file.name.split(".").pop() || "png").toLowerCase();
    file.arrayBuffer()
      .then(async (buf) => {
        const rel = await api.saveImage(Array.from(new Uint8Array(buf)), ext);
        if (editor.mode === "preview") editor.setMode("split");
        editor.insertText(`![](<${rel}>)`);
      })
      .catch((e) => console.error("粘贴图片失败：", e));
    return;
  }
}

onMounted(() => {
  bodyEl.value?.addEventListener("paste", onBodyPaste, true);
});
onUnmounted(() => {
  bodyEl.value?.removeEventListener("paste", onBodyPaste, true);
});
</script>

<style scoped>
.editor-pane {
  height: 100%;
  width: 100%;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--background-primary);
  overflow: hidden;
}

/* ---------- 头部（单行紧凑） ---------- */
.ep-header {
  height: 34px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px 0 12px;
  background: var(--background-secondary);
  border-bottom: 1px solid var(--background-modifier-border);
  overflow: hidden;
  flex-wrap: nowrap;
}
.ep-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 200px;
  overflow: hidden;
  color: var(--text-muted);
  cursor: text;
  border-radius: var(--radius-s);
  padding: 2px 5px;
  margin-left: -4px;
  transition: background var(--anim-fast);
  white-space: nowrap;
}
.ep-title:hover {
  background: var(--background-modifier-hover);
}
.ep-rename-hint {
  opacity: 0;
  color: var(--text-faint);
  flex-shrink: 0;
}
.ep-title:hover .ep-rename-hint {
  opacity: 0.9;
}
.ep-rename-input {
  width: 120px;
  max-width: 100%;
  height: 22px;
  background: var(--background-primary);
  border: 1px solid var(--interactive-accent);
  border-radius: var(--radius-s);
  padding: 0 6px;
  color: var(--text-normal);
  font-weight: 600;
}
.ep-title-icon {
  color: var(--text-faint);
  flex-shrink: 0;
}
.ep-title-text {
  font-weight: 600;
  color: var(--text-normal);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-dirty-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--interactive-accent);
  flex-shrink: 0;
}
.ep-flex-spacer {
  flex: 1 1 auto;
  min-width: 8px;
}

/* 紧凑图标格式栏 */
.ep-format {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 1px;
  flex-wrap: nowrap;
  padding: 0 4px 0 6px;
  border-left: 1px solid var(--background-modifier-border);
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.ep-format::-webkit-scrollbar {
  display: none;
}
.ep-f-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-s);
  color: var(--text-muted);
  transition: background var(--anim-fast), color var(--anim-fast);
}
.ep-f-btn:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.ep-f-sep {
  width: 1px;
  height: 14px;
  margin: 0 3px;
  background: var(--background-modifier-border);
  flex-shrink: 0;
}

/* 右侧操作按钮 */
.ep-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  padding-left: 4px;
}
.ep-ico-btn {
  width: 26px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-s);
  color: var(--text-muted);
  transition: background var(--anim-fast), color var(--anim-fast);
}
.ep-ico-btn:hover,
.ep-ico-btn.is-open {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.ep-txt-btn {
  height: 24px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: var(--radius-s);
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  white-space: nowrap;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.ep-txt-btn:hover,
.ep-txt-btn.is-open {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.ep-seg {
  display: flex;
  gap: 2px;
  background: var(--background-primary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  padding: 2px;
}
.ep-seg-btn {
  height: 20px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--radius-s);
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  white-space: nowrap;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.ep-seg-btn:hover {
  color: var(--text-normal);
}
.ep-seg-btn.is-active {
  background: var(--background-modifier-active-hover);
  color: var(--text-normal);
}

/* 外部修改冲突提示横幅 */
.ep-ext-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  background: var(--background-secondary-alt);
  border-bottom: 1px solid var(--background-modifier-border);
  font-size: var(--font-ui-smaller);
  color: var(--text-normal);
  flex-shrink: 0;
}
.ep-ext-ico {
  color: var(--callout-warn);
  flex-shrink: 0;
}
.ep-ext-msg {
  flex: 1;
}
.ep-ext-btn {
  height: 22px;
  padding: 0 9px;
  border-radius: var(--radius-s);
  background: var(--interactive-normal);
  color: var(--text-normal);
  font-size: var(--font-ui-smaller);
  transition: background var(--anim-fast);
}
.ep-ext-btn:hover {
  background: var(--interactive-hover);
}
.ep-ext-btn.is-primary {
  background: var(--interactive-accent);
  color: var(--text-on-accent);
}
.ep-ext-btn.is-primary:hover {
  background: var(--interactive-accent-hover);
}

/* 下拉内嵌内容 */
.ep-dd-tip {
  color: var(--text-faint);
  font-size: var(--font-ui-smaller);
  padding: 8px 10px;
  max-width: 240px;
  line-height: 1.5;
}
.ep-dd-slot-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 6px 10px;
  border-radius: var(--radius-s);
  color: var(--text-normal);
  font-size: var(--font-ui-size);
  text-align: left;
}
.ep-dd-slot-item:hover {
  background: var(--background-modifier-hover);
}
.ep-tag-box {
  padding: 6px;
  width: 240px;
}
.ep-tag-input {
  width: 100%;
}
.ep-tag-sug {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
}
.ep-tag-chip {
  background: var(--tag-background);
  color: var(--tag-color);
  border-radius: var(--radius-m);
  padding: 2px 8px;
  font-size: var(--font-ui-smaller);
}
.ep-tag-chip:hover {
  background: var(--tag-background-hover);
}

/* 引用笔记下拉 */
.ep-cite-box {
  padding: 6px;
  width: 300px;
}
.ep-cite-input {
  width: 100%;
}
.ep-cite-list {
  margin-top: 4px;
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ep-cite-item.is-selected {
  background: var(--background-modifier-hover);
}
.ep-cite-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.ep-cite-path {
  flex-shrink: 0;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-faint);
  font-size: var(--font-ui-smaller);
}

/* ---------- 主体 ---------- */
.ep-body {
  position: relative;
  flex: 1 1 0;
  width: 100%;
  min-height: 0;
  display: flex;
}
.ep-source,
.ep-preview {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.ep-splitter {
  width: 7px;
  margin: 0 -3px;
  flex: 0 0 auto;
  cursor: col-resize;
  position: relative;
  z-index: 5;
}
.ep-splitter::after {
  content: "";
  position: absolute;
  left: 3px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--background-modifier-border);
  transition: background var(--anim-fast), width var(--anim-fast);
}
.ep-splitter:hover::after {
  background: var(--interactive-accent);
  width: 2px;
}
.ep-empty {
  flex: 1;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--text-faint);
}
.ep-empty-actions {
  display: flex;
  gap: 8px;
}
.ep-empty-tips {
  margin-top: 4px;
  font-size: var(--font-ui-smaller);
  color: var(--text-faint);
}
</style>
