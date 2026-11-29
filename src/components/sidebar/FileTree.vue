<template>
  <div class="ft-children">
    <div v-for="entry in displayed" :key="entry.path" class="ft-item">
      <!-- 目录 -->
      <div
        v-if="entry.is_dir"
        class="emd-tree-item ft-row"
        :style="{ paddingLeft: 6 + depth * 14 + 'px' }"
        @click="vault.toggleExpand(entry.path)"
        @contextmenu.prevent.stop="emitMenu($event, entry)"
      >
        <Icon
          :name="vault.expanded[entry.path] ? 'chevron-down' : 'chevron-right'"
          :size="12"
        />
        <span class="ft-name">{{ entry.name }}</span>
      </div>
      <!-- 文件 -->
      <div
        v-else
        class="emd-tree-item ft-row"
        :class="{
          'is-active': isActive(entry),
          'is-multi-selected': ui.multiSelected.has(entry.path),
        }"
        :style="{ paddingLeft: 6 + depth * 14 + 'px' }"
        @click="openEntry(entry, $event)"
        @contextmenu.prevent.stop="emitMenu($event, entry)"
      >
        <Icon :name="iconFor(entry)" :size="14" class="ft-fileicon" />
        <span class="ft-name">{{ entry.name }}</span>
        <span v-if="ui.multiSelected.has(entry.path)" class="ft-check-badge">
          <Icon name="check" :size="11" />
        </span>
      </div>
      <FileTree
        v-if="entry.is_dir && vault.expanded[entry.path]"
        :dir="entry.path"
        :depth="depth + 1"
        :filter="filter"
        @menu="(e: unknown, entry: FsEntry) => emitMenu(e as MouseEvent, entry)"
        @open="(p: string) => emit('open', p)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "../common/Icon.vue";
import { useVaultStore } from "../../stores/vault";
import { useUiStore } from "../../stores/ui";
import { useEditorStore } from "../../stores/editor";
import { useSettingsStore } from "../../stores/settings";
import type { FsEntry } from "../../types";

const props = withDefaults(defineProps<{ dir: string; depth?: number; filter?: string }>(), {
  depth: 0,
  filter: "",
});
const emit = defineEmits<{
  menu: [event: MouseEvent, entry: FsEntry];
  open: [path: string];
}>();

const vault = useVaultStore();
const ui = useUiStore();
const editor = useEditorStore();
const children = ref<FsEntry[]>([]);

/** 载入当前目录一层（切换库/目录内容变化时自动重载） */
async function load() {
  let list = await vault.loadDir(props.dir);
  if (props.dir === "" || props.dir === "jots" || props.dir === "daily") {
    const jotDir = (useSettingsStore().data.daily_dir || "jots").replace(/^\/+$|\/+$/g, "");
    if (props.dir === "") {
      list = list.filter((e) => e.name !== jotDir && e.name !== "daily" && e.name !== "jots");
    }
  }
  list = list.filter((e) => e.kind !== "graph");
  children.value = list;
}

watch(
  () => [vault.root, vault.dirCache[props.dir]] as const,
  () => void load(),
  { immediate: true },
);

const displayed = computed(() => {
  const q = props.filter;
  const dirs = children.value.filter((e) => e.is_dir);
  let files = children.value.filter((e) => !e.is_dir);
  if (q) {
    files = files.filter((e) => e.name.toLowerCase().includes(q));
  }
  if (ui.fileSort === "mtime") {
    files = [...files].sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0));
  }
  return [...dirs, ...files];
});

function iconFor(e: FsEntry): string {
  if (e.kind === "md") return "file-text";
  if (e.kind === "text") return "file-code";
  if (e.kind === "canvas") return "layout-grid";
  if (e.kind === "graph") return "share-2";
  if (e.kind === "image") return "image";
  return "file-text";
}

function isActive(e: FsEntry): boolean {
  return e.path === editor.activePath && ui.view === "editor";
}

function openEntry(e: FsEntry, ev?: MouseEvent) {
  if (ev?.ctrlKey || ev?.metaKey) {
    ui.toggleMultiSelect(e.path);
    return;
  }
  ui.clearMultiSelect();
  if (e.kind === "md" || e.kind === "text") {
    emit("open", e.path);
    ui.view = "editor";
  } else if (e.kind === "canvas") {
    if (editor.isDirty) void editor.save();
    ui.canvasPath = e.path;
    ui.view = "canvas";
  } else if (e.kind === "graph") {
    if (editor.isDirty) void editor.save();
    ui.graphPath = e.path;
    ui.view = "graph";
  } else if (e.kind === "image") {
    emit("open", e.path);
  }
}

function emitMenu(ev: MouseEvent, entry: FsEntry) {
  emit("menu", ev, entry);
}
</script>

<style scoped>
.ft-row {
  gap: 5px;
  font-size: var(--font-ui-size);
}
.ft-fileicon {
  color: var(--text-faint);
  flex-shrink: 0;
}
.ft-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ft-row.is-multi-selected {
  background: var(--interactive-accent-hover-alt) !important;
  border-left: 3px solid var(--interactive-accent);
  padding-left: 4px !important;
}
.ft-row.is-multi-selected .ft-name {
  color: var(--text-accent);
  font-weight: 600;
}
.ft-check-badge {
  margin-left: auto;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--interactive-accent);
  color: var(--text-on-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
