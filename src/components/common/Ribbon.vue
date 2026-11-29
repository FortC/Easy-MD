<template>
  <div class="ribbon">
    <button
      v-for="b in topButtons"
      :key="b.name"
      class="rb-btn"
      :class="{ 'is-active': b.active }"
      :title="b.title"
      @click="b.action"
    >
      <Icon :name="b.icon" :size="17" />
      <span class="rb-label">{{ b.label }}</span>
    </button>
    <div class="rb-spacer" />
    <button class="rb-btn" :title="t('sp.cmdHint')" @click="ui.openSearch('command')">
      <Icon name="terminal" :size="16" />
    </button>
    <button class="rb-btn" :title="t('rb.settingsTitle')" @click="ui.settingsOpen = true">
      <Icon name="settings" :size="17" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import Icon from "./Icon.vue";
import { useUiStore } from "../../stores/ui";
import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n";

const ui = useUiStore();
const settings = useSettingsStore();

interface RibbonBtn {
  name: string;
  icon: string;
  label: string;
  title: string;
  action: () => void;
  active: boolean;
}

/** 图谱/日历为全屏独立视图：左侧栏不显示，点面板按钮时退回编辑器 */
const fullView = computed(() => ui.view === "graph" || ui.view === "calendar");

function showLeft(tab: "notes" | "jots" | "tags") {
  if (fullView.value) {
    ui.view = "editor";
    ui.leftVisible = true;
    ui.leftTab = tab;
    return;
  }
  // 再次点击当前已展开的标签页 → 折叠左侧栏（VS Code / Obsidian 体验）
  if (ui.leftVisible && ui.leftTab === tab) {
    ui.leftVisible = false;
  } else {
    ui.leftVisible = true;
    ui.leftTab = tab;
  }
}

const topButtons = computed<RibbonBtn[]>(() => [
  {
    name: "notes",
    icon: "file-text",
    label: t("rb.notes"),
    title: t("rb.notesTitle"),
    action: () => showLeft("notes"),
    active: !fullView.value && ui.leftVisible && ui.leftTab === "notes",
  },
  {
    name: "jots",
    icon: "pencil",
    label: t("rb.jot"),
    title: t("rb.jotListTitle"),
    action: () => showLeft("jots"),
    active: !fullView.value && ui.leftVisible && ui.leftTab === "jots",
  },
  {
    name: "tags",
    icon: "tag",
    label: t("rb.tags"),
    title: t("rb.tagsTitle"),
    action: () => showLeft("tags"),
    active: !fullView.value && ui.leftVisible && ui.leftTab === "tags",
  },
  {
    name: "graph",
    icon: "share-2",
    label: t("rb.graph"),
    title: t("rb.graphTitle"),
    action: () => {
      ui.view = ui.view === "graph" ? "editor" : "graph";
    },
    active: ui.view === "graph",
  },
  {
    name: "calendar",
    icon: "calendar-days",
    label: t("rb.calendar"),
    title: t("rb.calendarTitle"),
    action: () => {
      ui.view = ui.view === "calendar" ? "editor" : "calendar";
    },
    active: ui.view === "calendar",
  },
  {
    name: "theme",
    icon: settings.data.theme === "dark" ? "sun" : "moon",
    label: settings.data.theme === "dark" ? t("rb.light") : t("rb.dark"),
    title: settings.data.theme === "dark" ? t("rb.lightTitle") : t("rb.darkTitle"),
    action: () => settings.toggleTheme(),
    active: false,
  },
]);
</script>

<style scoped>
.ribbon {
  width: var(--ribbon-width);
  background: var(--background-secondary);
  border-right: 1px solid var(--background-modifier-border);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 6px 3px;
  gap: 2px;
  flex-shrink: 0;
  overflow-y: auto;
}
.rb-btn {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 7px 2px 6px;
  border-radius: var(--radius-s);
  color: var(--text-muted);
  transition: background var(--anim-fast), color var(--anim-fast);
}
.rb-btn:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.rb-btn.is-active {
  background: var(--background-modifier-active-hover);
  color: var(--text-normal);
}
.rb-btn.is-active::before {
  content: "";
  position: absolute;
  left: -3px;
  top: 7px;
  bottom: 7px;
  width: 2px;
  border-radius: 1px;
  background: var(--interactive-accent);
}
.rb-label {
  font-size: 10px;
  line-height: 1;
}
.rb-spacer {
  flex: 1;
  min-height: 12px;
}
</style>
