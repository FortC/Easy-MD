<template>
  <div
    v-if="editor.tabs.length > 0"
    ref="barEl"
    class="tabbar"
    :title="t('tab.newHint')"
    @wheel.prevent="onWheel"
    @dblclick.self="ui.openNewNote()"
  >
    <div
      v-for="tab in editor.tabs"
      :key="tab.path"
      class="tb-tab"
      :class="{
        'is-active': tab.path === editor.activePath,
        'is-pinned': tab.pinned,
        'is-dirty': tab.content !== tab.savedContent,
      }"
      :title="tab.path"
      @click="editor.activateTab(tab.path)"
      @auxclick.middle.prevent="editor.closeTab(tab.path)"
      @contextmenu.prevent.stop="openMenu($event, tab)"
    >
      <Icon
        v-if="tab.pinned"
        name="pin"
        :size="11"
        class="tb-pin-ico"
      />
      <Icon
        v-else
        :name="iconOf(tab.path)"
        :size="12"
        class="tb-file-ico"
      />
      <span class="tb-name">{{ labelOf(tab.path) }}</span>
      <span
        v-if="tab.content !== tab.savedContent"
        class="tb-dirty"
        :title="t('ed.unsaved')"
      />
      <button
        v-if="!tab.pinned"
        class="tb-close"
        :title="t('tab.close')"
        @click.stop="editor.closeTab(tab.path)"
      >
        <Icon name="x" :size="11" />
      </button>
    </div>

    <button
      class="tb-add"
      :title="t('fe.newNote')"
      @click="ui.openNewNote()"
    >
      <Icon name="plus" :size="13" />
    </button>

    <DropdownMenu
      :open="menu.open"
      :x="menu.x"
      :y="menu.y"
      :items="menuItems"
      @select="onMenuSelect"
      @close="menu.open = false"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import Icon from "../common/Icon.vue";
import DropdownMenu, { type DropItem } from "../common/DropdownMenu.vue";
import { useEditorStore, isMarkdownFile, type EditorTab } from "../../stores/editor";
import { useUiStore } from "../../stores/ui";
import { useVaultStore } from "../../stores/vault";
import { api } from "../../ipc/tauri";
import { copyText } from "../../lib/clipboard";
import { t } from "../../i18n";

const editor = useEditorStore();
const ui = useUiStore();
const vault = useVaultStore();
const barEl = ref<HTMLElement>();

function labelOf(path: string): string {
  const name = path.split("/").pop() || path;
  return isMarkdownFile(name) ? name.replace(/\.(md|markdown)$/i, "") : name;
}

function iconOf(path: string): string {
  return isMarkdownFile(path) ? "file-text" : "file-code";
}

function onWheel(e: WheelEvent) {
  if (!barEl.value) return;
  barEl.value.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
}

// 切换活动标签时自动滚动至可视区
watch(
  () => editor.activePath,
  async () => {
    await nextTick();
    const active = barEl.value?.querySelector<HTMLElement>(".tb-tab.is-active");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  },
);

const menu = reactive({
  open: false,
  x: 0,
  y: 0,
  tab: null as EditorTab | null,
});

function openMenu(ev: MouseEvent, tab: EditorTab) {
  menu.x = ev.clientX;
  menu.y = ev.clientY;
  menu.tab = tab;
  menu.open = true;
}

const menuItems = computed<DropItem[]>(() => {
  const tab = menu.tab;
  if (!tab) return [];
  const items: DropItem[] = [
    { key: "pin", label: tab.pinned ? t("tab.unpin") : t("tab.pin"), icon: "pin" },
    { key: "sep1", label: "", separator: true },
    { key: "close", label: t("tab.close"), icon: "x" },
    { key: "close-others", label: t("tab.closeOthers") },
    { key: "close-right", label: t("tab.closeRight") },
    { key: "close-all", label: t("tab.closeAll") },
  ];
  if (editor.closedTabs.length > 0) {
    items.push({ key: "reopen", label: t("tab.reopen"), icon: "rotate-ccw" });
  }
  items.push(
    { key: "sep2", label: "", separator: true },
    { key: "copy-full", label: t("fe.copyFullPath"), icon: "copy" },
    { key: "copy-rel", label: t("fe.copyRelPath"), icon: "copy" },
    { key: "reveal", label: t("tab.reveal"), icon: "folder-open" },
  );
  return items;
});

async function onMenuSelect(key: string) {
  menu.open = false;
  const tab = menu.tab;
  if (!tab) return;
  switch (key) {
    case "pin":
      editor.togglePinTab(tab.path);
      break;
    case "close":
      await editor.closeTab(tab.path);
      break;
    case "close-others":
      await editor.closeOtherTabs(tab.path);
      break;
    case "close-right":
      await editor.closeTabsToRight(tab.path);
      break;
    case "close-all":
      await editor.closeAllTabs();
      break;
    case "reopen":
      await editor.reopenClosedTab();
      break;
    case "copy-full": {
      const full = `${vault.root.replace(/[\\/]+$/, "")}\\${tab.path.replace(/\//g, "\\")}`;
      await copyText(full);
      break;
    }
    case "copy-rel":
      await copyText(tab.path);
      break;
    case "reveal":
      try {
        await api.revealInExplorer(tab.path);
      } catch (e) {
        console.error(e);
      }
      break;
  }
}
</script>

<style scoped>
.tabbar {
  height: 31px;
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  gap: 1px;
  padding: 0 4px;
  background: var(--background-secondary);
  border-bottom: 1px solid var(--background-modifier-border);
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  user-select: none;
}
.tabbar::-webkit-scrollbar {
  display: none;
}
.tb-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 72px;
  max-width: 196px;
  padding: 0 8px 0 10px;
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  border-right: 1px solid var(--background-modifier-border);
  cursor: pointer;
  flex-shrink: 0;
  position: relative;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.tb-tab:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.tb-tab.is-active {
  background: var(--background-primary);
  color: var(--text-normal);
  box-shadow: inset 0 2px 0 var(--interactive-accent);
}
.tb-tab.is-pinned {
  min-width: auto;
  padding-right: 10px;
}
.tb-pin-ico {
  color: var(--text-accent);
  flex-shrink: 0;
}
.tb-file-ico {
  color: var(--text-faint);
  flex-shrink: 0;
}
.tb-tab.is-active .tb-file-ico {
  color: var(--text-muted);
}
.tb-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tb-dirty {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--interactive-accent);
  flex-shrink: 0;
}
.tb-close {
  width: 18px;
  height: 18px;
  border-radius: var(--radius-s);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
  opacity: 0;
  flex-shrink: 0;
  transition: background var(--anim-fast), color var(--anim-fast), opacity var(--anim-fast);
}
.tb-tab:hover .tb-close,
.tb-tab.is-active .tb-close {
  opacity: 1;
}
.tb-close:hover {
  background: var(--background-modifier-active-hover);
  color: var(--text-normal);
}
.tb-add {
  width: 26px;
  margin: 3px 2px;
  border-radius: var(--radius-s);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
  flex-shrink: 0;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.tb-add:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
</style>
