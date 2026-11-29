<template>
  <div class="outline-panel">
    <div class="emd-panel-header">
      <span>{{ t("ol.title") }}</span>
      <span v-if="headings.length" class="ol-count">{{ headings.length }}</span>
    </div>
    <div class="ol-list">
      <div
        v-for="(h, i) in headings"
        :key="i"
        class="emd-tree-item"
        :class="{ 'is-active': i === activeIdx }"
        :style="{ paddingLeft: 6 + (h.level - 1) * 12 + 'px' }"
        @click="jumpTo(h)"
      >
        <span class="ol-text">{{ h.text || t("ol.emptyHeading") }}</span>
      </div>
      <div v-if="headings.length === 0" class="ol-empty">{{ t("ol.empty") }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useEditorStore } from "../../stores/editor";
import { parseHeadings } from "../../lib/markdown/renderer";
import { t } from "../../i18n";

const editor = useEditorStore();
const headings = computed(() =>
  editor.activePath && editor.isMarkdown ? parseHeadings(editor.content) : [],
);

/** 根据当前光标所在行高亮对应的大纲章节 */
const activeIdx = computed(() => {
  const curLine0 = editor.cursorLine - 1;
  let idx = -1;
  for (let i = 0; i < headings.value.length; i++) {
    if (headings.value[i].line <= curLine0) idx = i;
    else break;
  }
  return idx;
});

function jumpTo(h: { text: string; line: number }) {
  if (editor.mode === "preview") {
    // 阅读模式下直接平滑滚动到对应标题，不强行打断阅读状态
    window.dispatchEvent(new CustomEvent("emd-goto-anchor", { detail: h.text }));
  } else {
    window.dispatchEvent(new CustomEvent("emd-goto-line", { detail: h.line }));
  }
}
</script>

<style scoped>
.outline-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ol-count {
  color: var(--text-faint);
  font-size: var(--font-ui-smaller);
}
.ol-list {
  flex: 1;
  overflow-y: auto;
  padding: 2px 6px;
}
.ol-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-ui-size);
}
.ol-empty {
  color: var(--text-faint);
  text-align: center;
  padding: 16px 8px;
}
</style>
