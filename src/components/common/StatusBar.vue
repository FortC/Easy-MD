<template>
  <div class="statusbar">
    <div class="sb-left">
      <span v-if="sync.running" class="sb-item sb-sync">
        <Icon name="refresh-cw" :size="12" /> {{ sync.message || t("ai.thinking") }}
        <template v-if="sync.total > 0">（{{ sync.done }}/{{ sync.total }}）</template>
      </span>
      <span v-else-if="sync.lastError" class="sb-item sb-sync-err" :title="sync.lastError">
        <Icon name="alert-triangle" :size="12" /> {{ t("sb.syncFail") }}
      </span>
      <span v-if="editor.saveError" class="sb-item sb-save-err" :title="editor.saveError">
        <Icon name="alert-triangle" :size="12" /> {{ t("sb.saveFail") }}
      </span>
      <span v-if="editor.saving" class="sb-item">{{ t("sb.saving") }}</span>
      <span v-else-if="editor.isDirty" class="sb-item">{{ t("sb.unsaved") }}</span>
      <button
        v-if="updater.hasUpdate && updater.result"
        class="sb-item sb-btn sb-upd"
        :title="t('upd.sbHint')"
        @click="ui.openSettings('about')"
      >
        <Icon name="download" :size="11" />
        {{ tf("upd.sbBadge", { v: updater.result.latest_version }) }}
      </button>
    </div>

    <div class="sb-right">
      <!-- 光标位置与选区：点击跳转到指定行（Notepad++ 经典） -->
      <button
        v-if="editor.isOpen && editor.mode !== 'preview'"
        class="sb-item sb-btn"
        :title="t('sb.gotoHint')"
        @click="ui.gotoLineOpen = true"
      >
        {{ tf("sb.lnCol", { ln: editor.cursorLine, col: editor.cursorCol }) }}
        <template v-if="editor.selectionLen > 0">
          {{ tf("sb.sel", { n: editor.selectionLen }) }}
        </template>
      </button>

      <!-- 字数与行数（悬停显示完整统计与阅读时长） -->
      <span
        v-if="editor.isOpen"
        class="sb-item"
        :title="
          tf('sb.statsDetail', {
            w: editor.wordCount,
            c: editor.charCount,
            l: editor.lineCount,
            m: editor.readingMinutes,
          })
        "
      >
        {{ tf("sb.words", { n: editor.wordCount }) }} · {{ tf("sb.lines", { n: editor.lineCount }) }}
      </span>

      <!-- 反链数：点击展开右侧反链面板 -->
      <button
        v-if="backlinkCount > 0"
        class="sb-item sb-btn"
        @click="openBacklinks"
      >
        <Icon name="link" :size="11" /> {{ tf("sb.backlinks", { n: backlinkCount }) }}
      </button>

      <!-- 缩放百分比（非 100% 时显示，点击一键复位） -->
      <button
        v-if="editor.zoom !== 100"
        class="sb-item sb-btn"
        :title="t('sb.zoomHint')"
        @click="editor.resetZoom()"
      >
        {{ editor.zoom }}%
      </button>

      <!-- 行号开关 -->
      <button
        v-if="editor.isOpen && editor.mode !== 'preview'"
        class="sb-item sb-btn"
        :class="{ 'is-dim': !settings.data.show_line_numbers }"
        :title="t('sb.lnHint')"
        @click="toggleLineNumbers"
      >
        {{ t("sb.lnOn") }}
      </button>

      <!-- 自动换行开关（Alt+Z） -->
      <button
        v-if="editor.isOpen && editor.mode !== 'preview'"
        class="sb-item sb-btn"
        :class="{ 'is-dim': !settings.data.word_wrap }"
        :title="t('sb.wrapHint')"
        @click="toggleWordWrap"
      >
        {{ settings.data.word_wrap ? t("sb.wrapOn") : t("sb.wrapOff") }}
      </button>

      <!-- 换行符格式 CRLF / LF（点击切换转换） -->
      <button
        v-if="editor.isOpen"
        ref="eolBtn"
        class="sb-item sb-btn"
        :title="t('sb.eolHint')"
        @pointerdown.stop
        @click="eolOpen = !eolOpen"
      >
        {{ editor.eol }}
      </button>
      <DropdownMenu
        :open="eolOpen"
        :anchor="eolBtn"
        align="right"
        :items="eolItems"
        @select="onEolSelect"
        @close="eolOpen = false"
      />

      <!-- 文件编码检测与转换 -->
      <button
        v-if="editor.isOpen && editor.encoding"
        ref="encBtn"
        class="sb-item sb-btn"
        :title="t('sb.encToUtf8')"
        @pointerdown.stop
        @click="encOpen = !encOpen"
      >
        {{ editor.encoding }}
      </button>
      <DropdownMenu
        :open="encOpen"
        :anchor="encBtn"
        align="right"
        :items="encItems"
        @select="onEncSelect"
        @close="encOpen = false"
      />

      <!-- 编辑模式：点击快速循环切换 -->
      <button
        v-if="editor.isOpen && editor.isMarkdown"
        class="sb-item sb-btn"
        :title="t('sb.modeHint')"
        @click="editor.cycleMode()"
      >
        {{ modeLabel }}
      </button>

      <span class="sb-item sb-ver" :title="`EasyMD v${appVersion} ${BUILD_ID}`">
        v{{ appVersion }}
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import Icon from "./Icon.vue";
import DropdownMenu, { type DropItem } from "./DropdownMenu.vue";
import { useEditorStore } from "../../stores/editor";
import { useNotesIndexStore } from "../../stores/notesIndex";
import { useSettingsStore } from "../../stores/settings";
import { useUiStore } from "../../stores/ui";
import { useSyncStore } from "../../stores/sync";
import { useUpdaterStore } from "../../stores/updater";
import { BUILD_ID, APP_VERSION } from "../../build";
import { t, tf } from "../../i18n";

const editor = useEditorStore();
const indexStore = useNotesIndexStore();
const settings = useSettingsStore();
const ui = useUiStore();
const sync = useSyncStore();
const updater = useUpdaterStore();
const backlinkCount = ref(0);
const appVersion = ref(APP_VERSION);

// ---- 换行符切换 ----
const eolOpen = ref(false);
const eolBtn = ref<HTMLElement>();
const eolItems = computed<DropItem[]>(() => [
  { key: "LF", label: t("sb.eolToLf"), icon: editor.eol === "LF" ? "check" : undefined },
  { key: "CRLF", label: t("sb.eolToCrlf"), icon: editor.eol === "CRLF" ? "check" : undefined },
]);

async function onEolSelect(key: string) {
  eolOpen.value = false;
  if (key !== "LF" && key !== "CRLF") return;
  try {
    await editor.convertEol(key);
  } catch (e) {
    alert(String(e));
  }
}

// ---- 文件编码转换 ----
const encOpen = ref(false);
const encBtn = ref<HTMLElement>();
const encItems = computed<DropItem[]>(() => [
  { key: "utf-8", label: t("sb.encToUtf8"), icon: editor.encoding === "UTF-8" ? "check" : undefined },
  { key: "utf-8-bom", label: t("sb.encToUtf8Bom"), icon: editor.encoding === "UTF-8 BOM" ? "check" : undefined },
  { key: "gb18030", label: t("sb.encToGb"), icon: editor.encoding.startsWith("GB18030") ? "check" : undefined },
]);

async function onEncSelect(key: string) {
  encOpen.value = false;
  if (!editor.activePath) return;
  if (key === "utf-8" && editor.encoding === "UTF-8") return;
  if (key === "utf-8-bom" && editor.encoding === "UTF-8 BOM") return;
  if (key === "gb18030" && editor.encoding === "GB18030") return;
  const confirmKey =
    key === "gb18030"
      ? "sb.encGbConfirm"
      : key === "utf-8-bom"
        ? "sb.encUtf8BomConfirm"
        : "sb.encUtf8Confirm";
  if (!confirm(t(confirmKey))) return;
  try {
    await editor.convertEncoding(key as "utf-8" | "utf-8-bom" | "gb18030");
  } catch (e) {
    alert(`${t("sb.encFail")}: ${e}`);
  }
}

function toggleLineNumbers() {
  settings.data.show_line_numbers = !settings.data.show_line_numbers;
  void settings.persist();
}

function toggleWordWrap() {
  settings.data.word_wrap = !settings.data.word_wrap;
  void settings.persist();
}

function openBacklinks() {
  ui.rightVisible = true;
  ui.rightTab = "backlinks";
}

const modeLabel = computed(
  () =>
    ({ source: t("sb.source"), preview: t("sb.preview"), split: t("sb.split") })[
      editor.mode
    ] || "",
);

// 反链数随活动笔记与索引变化按需刷新（彻底移除旧 500ms 轮询定时器）
let reqSeq = 0;
async function refreshBacklinks() {
  if (!editor.activePath || !editor.isMarkdown) {
    backlinkCount.value = 0;
    return;
  }
  const seq = ++reqSeq;
  try {
    const list = await indexStore.backlinksOf(editor.activePath);
    if (seq === reqSeq) backlinkCount.value = list.length;
  } catch {
    if (seq === reqSeq) backlinkCount.value = 0;
  }
}

watch(
  () => [editor.activePath, indexStore.notes] as const,
  () => void refreshBacklinks(),
  { immediate: true },
);

onMounted(async () => {
  try {
    appVersion.value = await getVersion();
  } catch {
    /* 保持 build.ts 兜底值 */
  }
});
</script>

<style scoped>
.statusbar {
  height: var(--statusbar-height);
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--background-secondary);
  border-top: 1px solid var(--background-modifier-border);
  padding: 0 8px;
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
  flex-shrink: 0;
  user-select: none;
  gap: 8px;
}
.sb-left,
.sb-right {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
}
.sb-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.sb-btn {
  cursor: pointer;
  border-radius: var(--radius-s);
  padding: 1px 5px;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.sb-btn:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.sb-btn.is-dim {
  color: var(--text-faint);
}
.sb-sync {
  color: var(--text-accent);
}
.sb-upd {
  color: var(--text-accent);
  background: var(--interactive-accent-hover-alt);
  font-weight: 600;
}
.sb-upd:hover {
  background: var(--interactive-accent);
  color: var(--text-on-accent);
}
.sb-sync-err,
.sb-save-err {
  color: var(--text-error);
  cursor: help;
}
.sb-ver {
  color: var(--text-faint);
  font-size: 10px;
  user-select: text;
  padding-left: 2px;
}
</style>
