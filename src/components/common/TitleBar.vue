<template>
  <div class="titlebar">
    <div class="titlebar-left">
      <button
        class="tb-ico-btn"
        :class="{ 'is-active': ui.leftVisible && !ui.focusMode }"
        :title="t('fe.toggleLeft')"
        @click="ui.toggleLeftSidebar()"
      >
        <Icon name="panel-left" :size="14" />
      </button>
      <span class="titlebar-name">EasyMD</span>
      <button
        v-if="vaultName"
        ref="vaultBtn"
        class="titlebar-vault-btn"
        :title="t('vs.switch')"
        @pointerdown.stop
        @click="vaultMenuOpen = !vaultMenuOpen"
      >
        <span class="titlebar-vault-prefix">{{ t("vs.prefix") }}</span>{{ vaultName }}
        <Icon name="chevron-down" :size="10" class="titlebar-vault-caret" />
      </button>
    </div>

    <!-- 知识库切换下拉 -->
    <DropdownMenu
      :open="vaultMenuOpen"
      :anchor="vaultBtn"
      align="left"
      :title="t('vs.switch')"
      @close="vaultMenuOpen = false"
    >
      <button
        v-for="v in vault.vaultList"
        :key="v.path"
        class="tb-vault-item"
        :class="{ 'is-current': v.path === vault.root }"
        @click="switchVault(v.path)"
      >
        <Icon :name="v.path === vault.root ? 'check' : 'book'" :size="13" />
        <span class="tb-vault-name">{{ v.name }}</span>
      </button>
      <div class="emd-dd-sep" />
      <button class="tb-vault-item" @click="backToPicker">
        <Icon name="external-link" :size="13" />
        <span>{{ t("vs.back") }}</span>
      </button>
    </DropdownMenu>

    <!-- 全局搜索/命令入口 -->
    <div class="titlebar-search" data-tauri-drag-region>
      <div class="ts-box" :title="t('tb.cmdHint')" @pointerdown.stop @click="openSearch">
        <Icon name="search" :size="13" />
        <span class="ts-hint">{{ t("tb.searchHint") }}</span>
        <span class="ts-kbd">Ctrl+P</span>
      </div>
    </div>

    <div class="titlebar-drag" data-tauri-drag-region />

    <div class="titlebar-right-tools">
      <button
        class="tb-ico-btn"
        :class="{ 'is-active': ui.focusMode }"
        :title="ui.focusMode ? t('ed.focusOff') : t('ed.focusOn')"
        @click="ui.toggleFocusMode()"
      >
        <Icon :name="ui.focusMode ? 'minimize-2' : 'maximize-2'" :size="13" />
      </button>
      <button
        v-if="ui.view === 'editor'"
        class="tb-ico-btn"
        :class="{ 'is-active': ui.rightVisible && !ui.focusMode }"
        :title="ui.rightVisible ? t('ws.collapse') : t('ws.expand')"
        @click="ui.toggleRightSidebar()"
      >
        <Icon name="panel-right" :size="14" />
      </button>
    </div>

    <div class="titlebar-controls">
      <button class="tb-btn" :title="t('tb.min')" @click="minimize">
        <Icon name="minus" :size="14" />
      </button>
      <button class="tb-btn" :title="t('tb.max')" @click="toggleMax">
        <Icon name="square" :size="12" />
      </button>
      <button class="tb-btn tb-close" :title="t('c.close')" @click="closeWin">
        <Icon name="x" :size="14" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Icon from "./Icon.vue";
import DropdownMenu from "./DropdownMenu.vue";
import { useVaultStore } from "../../stores/vault";
import { useEditorStore } from "../../stores/editor";
import { useUiStore } from "../../stores/ui";
import { t } from "../../i18n";

const vault = useVaultStore();
const editor = useEditorStore();
const ui = useUiStore();
const vaultMenuOpen = ref(false);
const vaultBtn = ref<HTMLElement>();

const vaultName = computed(() => {
  if (!vault.opened || !vault.root) return "";
  const parts = vault.root.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || vault.root;
});

onMounted(async () => {
  await vault.loadVaultList();
});

async function switchVault(path: string) {
  vaultMenuOpen.value = false;
  if (path === vault.root) return;
  try {
    if (editor.hasAnyDirty) await editor.saveAll();
    if (vault.opened) await vault.close();
    await vault.open(path);
  } catch (e) {
    console.error("switch vault failed:", e);
  }
}

async function backToPicker() {
  vaultMenuOpen.value = false;
  if (editor.hasAnyDirty) await editor.saveAll();
  ui.view = "editor";
  await vault.close();
}

function openSearch() {
  ui.openSearch("file");
}

const win = getCurrentWindow();
const minimize = () => win.minimize();
const toggleMax = () => win.toggleMaximize();
const closeWin = () => win.close();
</script>

<style scoped>
.titlebar {
  height: var(--titlebar-height);
  display: flex;
  align-items: stretch;
  background: var(--titlebar-background);
  border-bottom: 1px solid var(--background-modifier-border);
  user-select: none;
  flex-shrink: 0;
}
.titlebar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  color: var(--text-muted);
  font-size: var(--font-ui-size);
  flex-shrink: 0;
}
.titlebar-name {
  color: var(--text-normal);
  font-weight: 600;
  letter-spacing: 0.02em;
}
.titlebar-vault-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 9px;
  border-radius: var(--radius-s);
  font-size: var(--font-ui-size);
  font-weight: 600;
  color: var(--text-normal);
  border: 1px solid var(--background-modifier-border);
  background: var(--background-primary);
  transition: background var(--anim-fast);
}
.titlebar-vault-btn:hover {
  background: var(--background-modifier-hover);
  border-color: var(--background-modifier-border-hover);
}
.titlebar-vault-prefix {
  font-weight: 400;
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
}
.titlebar-vault-caret {
  opacity: 0.6;
}
.tb-vault-item {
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
.tb-vault-item:hover {
  background: var(--background-modifier-hover);
}
.tb-vault-item.is-current {
  color: var(--text-accent);
}
.tb-vault-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.titlebar-search {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 12px;
}
.ts-box {
  width: min(360px, 100%);
  height: 26px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 10px;
  border-radius: var(--radius-m);
  border: 1px solid var(--background-modifier-border);
  background: var(--background-primary);
  color: var(--text-faint);
  cursor: pointer;
  transition: border-color var(--anim-fast), background var(--anim-fast);
}
.ts-box:hover {
  border-color: var(--background-modifier-border-hover);
  background: var(--background-primary-alt);
}
.ts-hint {
  flex: 1;
  font-size: var(--font-ui-smaller);
  text-align: left;
}
.ts-kbd {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--radius-s);
  border: 1px solid var(--background-modifier-border);
  color: var(--text-faint);
  white-space: nowrap;
}
.titlebar-drag {
  flex: 0 1 20px;
}
.titlebar-right-tools {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
}
.tb-ico-btn {
  width: 28px;
  height: 26px;
  border-radius: var(--radius-s);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  transition: background var(--anim-fast), color var(--anim-fast);
}
.tb-ico-btn:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.tb-ico-btn.is-active {
  color: var(--text-accent);
}
.titlebar-controls {
  display: flex;
}
.tb-btn {
  width: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  transition: background var(--anim-fast);
}
.tb-btn:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.tb-close:hover {
  background: var(--tb-close-hover);
  color: var(--tb-close-hover-fg);
}
</style>
