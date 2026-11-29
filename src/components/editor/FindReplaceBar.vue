<template>
  <transition name="emd-pop">
    <div v-if="ui.findOpen" class="fr-box" @keydown.esc.stop="close">
      <div class="fr-row">
        <button
          class="fr-ico-btn"
          :title="t('fr.toggleReplace')"
          @click="ui.findReplaceOpen = !ui.findReplaceOpen"
        >
          <Icon :name="ui.findReplaceOpen ? 'chevron-down' : 'chevron-right'" :size="13" />
        </button>
        <input
          ref="findInput"
          v-model="query"
          type="text"
          class="fr-input"
          :placeholder="t('fr.findPh')"
          @keydown.enter.exact.prevent="nav('next')"
          @keydown.shift.enter.prevent="nav('prev')"
        />
        <div class="fr-toggles">
          <button
            class="fr-flag"
            :class="{ 'is-on': caseSensitive }"
            :title="t('fr.case')"
            @click="caseSensitive = !caseSensitive"
          >
            Aa
          </button>
          <button
            class="fr-flag"
            :class="{ 'is-on': wholeWord }"
            :title="t('fr.word')"
            @click="wholeWord = !wholeWord"
          >
            ab
          </button>
          <button
            class="fr-flag"
            :class="{ 'is-on': regexp }"
            :title="t('fr.regex')"
            @click="regexp = !regexp"
          >
            .*
          </button>
        </div>
        <span
          class="fr-count"
          :class="{ 'is-err': stats.error || (query && stats.total === 0) }"
        >
          {{ countLabel }}
        </span>
        <button class="fr-ico-btn" :title="t('fr.prev')" @click="nav('prev')">
          <Icon name="arrow-up" :size="13" />
        </button>
        <button class="fr-ico-btn" :title="t('fr.next')" @click="nav('next')">
          <Icon name="arrow-down" :size="13" />
        </button>
        <button class="fr-ico-btn" :title="t('c.close')" @click="close">
          <Icon name="x" :size="13" />
        </button>
      </div>

      <div v-if="ui.findReplaceOpen" class="fr-row fr-row-replace">
        <span class="fr-spacer" />
        <input
          ref="replaceInput"
          v-model="replaceText"
          type="text"
          class="fr-input"
          :placeholder="t('fr.replacePh')"
          @keydown.enter.exact.prevent="doReplace('one')"
          @keydown.ctrl.alt.enter.prevent="doReplace('all')"
        />
        <button class="fr-act-btn" :title="t('fr.replace')" @click="doReplace('one')">
          {{ t("fr.replace") }}
        </button>
        <button class="fr-act-btn" :title="t('fr.replaceAll')" @click="doReplace('all')">
          {{ t("fr.replaceAll") }}
        </button>
      </div>
    </div>
  </transition>

  <!-- 跳转到指定行弹窗（支持 42 或 42:10） -->
  <transition name="emd-fade">
    <div v-if="ui.gotoLineOpen" class="emd-modal-bg" @click.self="closeGoto">
      <div class="emd-modal gt-modal">
        <div class="gt-title">{{ t("gt.title") }}</div>
        <input
          ref="gotoInput"
          v-model="gotoVal"
          type="text"
          :placeholder="tf('gt.ph', { n: editor.lineCount })"
          @keydown.enter.prevent="confirmGoto"
          @keydown.esc.prevent="closeGoto"
        />
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import Icon from "../common/Icon.vue";
import { useUiStore } from "../../stores/ui";
import { useEditorStore } from "../../stores/editor";
import { t, tf } from "../../i18n";

const ui = useUiStore();
const editor = useEditorStore();

const query = ref("");
const replaceText = ref("");
const caseSensitive = ref(false);
const wholeWord = ref(false);
const regexp = ref(false);
const stats = reactive({ total: 0, current: 0, error: false });

const findInput = ref<HTMLInputElement>();
const replaceInput = ref<HTMLInputElement>();
const gotoInput = ref<HTMLInputElement>();
const gotoVal = ref("");

const countLabel = computed(() => {
  if (!query.value) return "";
  if (stats.error) return t("fr.badRegex");
  if (stats.total === 0) return t("fr.noResult");
  const maxSuffix = stats.total >= 5000 ? "+" : "";
  return `${stats.current || 1} / ${stats.total}${maxSuffix}`;
});

function pushQuery(jump = false) {
  window.dispatchEvent(
    new CustomEvent("emd-find-query", {
      detail: {
        search: query.value,
        replace: replaceText.value,
        caseSensitive: caseSensitive.value,
        wholeWord: wholeWord.value,
        regexp: regexp.value,
        jump,
      },
    }),
  );
}

watch([query, caseSensitive, wholeWord, regexp], () => {
  if (ui.findOpen) pushQuery(true);
});

watch(replaceText, () => {
  if (ui.findOpen) pushQuery(false);
});

watch(
  () => ui.findOpen,
  async (open) => {
    if (open) {
      // 阅读模式没有源码编辑器：切到分屏让查找结果直接可见并可编辑
      if (editor.mode === "preview") editor.setMode("split");
      await nextTick();
      findInput.value?.focus();
      findInput.value?.select();
      if (query.value) pushQuery(false);
    }
  },
);

watch(
  () => ui.gotoLineOpen,
  async (open) => {
    if (open) {
      gotoVal.value = `${editor.cursorLine}`;
      await nextTick();
      gotoInput.value?.focus();
      gotoInput.value?.select();
    }
  },
);

function nav(dir: "next" | "prev") {
  if (!query.value) return;
  window.dispatchEvent(new CustomEvent("emd-find-nav", { detail: dir }));
}

function doReplace(mode: "one" | "all") {
  if (!query.value) return;
  pushQuery(false);
  window.dispatchEvent(new CustomEvent("emd-find-replace", { detail: mode }));
}

function close() {
  ui.closeFind();
  window.dispatchEvent(new CustomEvent("emd-find-clear"));
}

function closeGoto() {
  ui.gotoLineOpen = false;
}

function confirmGoto() {
  const raw = gotoVal.value.trim();
  const m = /^(\d+)(?::(\d+))?$/.exec(raw);
  closeGoto();
  if (!m) return;
  const line = Math.max(0, Number(m[1]) - 1);
  const col = m[2] ? Math.max(0, Number(m[2]) - 1) : 0;
  if (editor.mode === "preview") editor.setMode("split");
  setTimeout(() => {
    window.dispatchEvent(new CustomEvent("emd-goto-line", { detail: { line, col } }));
  }, 20);
}

function onFindOpen(e: Event) {
  const d = (e as CustomEvent<{ replace?: boolean; initial?: string }>).detail;
  if (d?.initial) query.value = d.initial;
  nextTick(() => {
    if (d?.replace && query.value) {
      replaceInput.value?.focus();
      replaceInput.value?.select();
    } else {
      findInput.value?.focus();
      findInput.value?.select();
    }
    if (query.value) pushQuery(true);
  });
}

function onFindStats(e: Event) {
  const d = (e as CustomEvent<{ total: number; current: number; error: boolean }>).detail;
  stats.total = d.total;
  stats.current = d.current;
  stats.error = d.error;
}

onMounted(() => {
  window.addEventListener("emd-find-open", onFindOpen);
  window.addEventListener("emd-find-stats", onFindStats);
});
onUnmounted(() => {
  window.removeEventListener("emd-find-open", onFindOpen);
  window.removeEventListener("emd-find-stats", onFindStats);
});
</script>

<style scoped>
.fr-box {
  position: absolute;
  top: 8px;
  right: 16px;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  box-shadow: var(--shadow-l2);
  width: min(440px, calc(100% - 24px));
}
.fr-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.fr-spacer {
  width: 24px;
  flex-shrink: 0;
}
.fr-input {
  flex: 1;
  min-width: 110px;
  height: 26px !important;
  font-size: var(--font-ui-size);
  padding: 0 7px !important;
}
.fr-toggles {
  display: inline-flex;
  gap: 2px;
  flex-shrink: 0;
}
.fr-flag {
  height: 24px;
  min-width: 24px;
  padding: 0 5px;
  border-radius: var(--radius-s);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  transition: background var(--anim-fast), color var(--anim-fast);
}
.fr-flag:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.fr-flag.is-on {
  background: var(--interactive-accent-hover-alt);
  color: var(--text-accent);
  font-weight: 600;
}
.fr-count {
  min-width: 48px;
  text-align: center;
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
  white-space: nowrap;
}
.fr-count.is-err {
  color: var(--text-error);
}
.fr-ico-btn {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-s);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  flex-shrink: 0;
  transition: background var(--anim-fast), color var(--anim-fast);
}
.fr-ico-btn:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}
.fr-act-btn {
  height: 26px;
  padding: 0 9px;
  border-radius: var(--radius-s);
  background: var(--interactive-normal);
  color: var(--text-normal);
  font-size: var(--font-ui-smaller);
  white-space: nowrap;
  flex-shrink: 0;
  transition: background var(--anim-fast);
}
.fr-act-btn:hover {
  background: var(--interactive-hover);
}
.gt-modal {
  width: 380px;
  padding: 16px;
  gap: 10px;
  margin-top: -20vh;
}
.gt-title {
  font-size: var(--font-ui-medium);
  font-weight: 600;
  color: var(--text-normal);
}
</style>
