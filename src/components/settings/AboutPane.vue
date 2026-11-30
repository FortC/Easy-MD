<template>
  <div class="ab-head">
    <div class="ab-name">EasyMD</div>
    <p class="ab-tagline">{{ t("st.about.tagline") }}</p>
  </div>
  <div class="st-row">
    <label>{{ t("st.about.version") }}</label>
    <span class="ab-value">v{{ version }}</span>
    <span v-if="updater.info" class="ab-cohort">
      {{ tf("upd.cohort", { n: updater.info.cohort }) }}
    </span>
  </div>

  <!-- 灰度增量更新区 -->
  <div class="st-row">
    <label>{{ t("upd.channel") }}</label>
    <div class="st-seg">
      <button
        :class="{ 'is-on': settings.data.update_channel !== 'beta' }"
        @click="setChannel('stable')"
      >
        {{ t("upd.stable") }}
      </button>
      <button
        :class="{ 'is-on': settings.data.update_channel === 'beta' }"
        @click="setChannel('beta')"
      >
        {{ t("upd.beta") }}
      </button>
    </div>
  </div>
  <div class="st-row">
    <label>{{ t("upd.autoCheck") }}</label>
    <div class="st-seg">
      <button
        :class="{ 'is-on': settings.data.auto_check_update }"
        @click="setAutoCheck(true)"
      >
        {{ t("st.on") }}
      </button>
      <button
        :class="{ 'is-on': !settings.data.auto_check_update }"
        @click="setAutoCheck(false)"
      >
        {{ t("st.off") }}
      </button>
    </div>
  </div>
  <div class="st-row">
    <label>{{ t("upd.section") }}</label>
    <button
      class="emd-btn"
      :disabled="updater.checking || updater.applying"
      @click="updater.check(false)"
    >
      <Icon name="refresh-cw" :size="13" />
      {{ updater.checking ? t("upd.checking") : t("upd.checkBtn") }}
    </button>
    <span v-if="statusLine" class="ab-upd-status" :class="{ 'is-err': !!updater.error }">
      {{ statusLine }}
    </span>
  </div>

  <!-- 命中新版本卡片（含更新要点与增量进度条） -->
  <div v-if="updater.hasUpdate && updater.result" class="ab-upd-box">
    <div class="ab-upd-head">
      <span class="ab-upd-ver">
        {{ tf("upd.found", { v: updater.result.latest_version, size: fmtBytes(updater.result.total_size) }) }}
      </span>
      <span class="ab-upd-rollout">{{ updater.result.rollout_percent }}%</span>
    </div>
    <p v-if="updater.result.notes" class="ab-upd-notes">{{ updater.result.notes }}</p>

    <div v-if="updater.applying && updater.progress" class="ab-upd-prog">
      <div class="ab-upd-bar">
        <div class="ab-upd-fill" :style="{ width: updater.progress.percent + '%' }" />
      </div>
      <div class="ab-upd-ptext">{{ progressText }}</div>
    </div>

    <div class="ab-upd-actions">
      <button
        class="emd-btn emd-btn-accent"
        :disabled="updater.applying"
        @click="updater.applyUpdate()"
      >
        <Icon name="download" :size="13" />
        {{ t("upd.applyBtn") }}
      </button>
      <button
        v-if="updater.result.installer_url"
        class="emd-btn"
        :disabled="updater.applying"
        @click="openExternal(updater.result.installer_url!)"
      >
        <Icon name="external-link" :size="13" />
        {{ t("upd.dlInstaller") }}
      </button>
    </div>
  </div>

  <div class="st-row">
    <label>{{ t("st.about.author") }}</label>
    <span class="ab-value ab-select">{{ AUTHOR }}</span>
  </div>
  <div class="st-row">
    <label>{{ t("st.about.email") }}</label>
    <span class="ab-value ab-select">{{ EMAIL }}</span>
    <button class="emd-btn" @click="copyEmail">
      <Icon :name="copied ? 'check' : 'copy'" :size="13" />
      {{ copied ? t("st.about.copied") : t("st.about.copy") }}
    </button>
  </div>
  <div class="st-row">
    <label>{{ t("st.about.repo") }}</label>
    <a class="ab-link" :href="REPO" @click.prevent="openExternal(REPO)">
      <Icon name="external-link" :size="13" /> github.com/FortC/Easy-MD
    </a>
  </div>
  <div class="st-row">
    <label>{{ t("st.about.license") }}</label>
    <span class="ab-value">MIT</span>
  </div>
  <p class="st-tip">{{ t("st.about.tip") }}</p>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import Icon from "../common/Icon.vue";
import { useSettingsStore } from "../../stores/settings";
import { useUpdaterStore } from "../../stores/updater";
import { t, tf } from "../../i18n";
import pkg from "../../../package.json";

const AUTHOR = "Caoyuhao";
const EMAIL = "1245507952@qq.com";
const REPO = "https://github.com/FortC/Easy-MD";

const settings = useSettingsStore();
const updater = useUpdaterStore();

function openExternal(url: string) {
  window.open(url, "_blank");
}

const version = ref(pkg.version);
getVersion()
  .then((v) => (version.value = v))
  .catch(() => {});

onMounted(() => {
  if (!updater.info) void updater.init();
});

function setChannel(ch: "stable" | "beta") {
  if (settings.data.update_channel === ch) return;
  settings.data.update_channel = ch;
  void settings.persist();
  void updater.check(false);
}

function setAutoCheck(on: boolean) {
  settings.data.auto_check_update = on;
  void settings.persist();
}

function fmtBytes(n: number): string {
  if (!n || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const statusLine = computed(() => {
  if (updater.error) return updater.error;
  if (!updater.result) return "";
  const r = updater.result;
  if (r.has_update) return "";
  if (!r.eligible && r.latest_version !== r.current_version && r.rollout_percent < 100) {
    return tf("upd.grayPending", { v: r.latest_version, p: r.rollout_percent, c: r.cohort });
  }
  return tf("upd.upToDate", { v: r.current_version });
});

const progressText = computed(() => {
  const p = updater.progress;
  if (!p) return "";
  if (p.phase === "scanning") return t("upd.phaseScanning");
  if (p.phase === "verifying") return t("upd.phaseVerifying");
  if (p.phase === "applying") return t("upd.phaseApplying");
  return tf("upd.phaseDownloading", {
    reused: fmtBytes(p.reused_bytes),
    down: fmtBytes(p.downloaded_bytes),
  });
});

const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

async function copyEmail() {
  try {
    await navigator.clipboard.writeText(EMAIL);
    copied.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied.value = false), 2000);
  } catch {
    /* 邮箱文本可选中手动复制 */
  }
}
</script>

<style scoped>
.ab-head {
  padding: 10px 0 8px;
}
.ab-name {
  font-size: 20px;
  font-weight: 700;
  color: var(--text-normal);
}
.ab-tagline {
  margin-top: 4px;
  color: var(--text-muted);
}
.st-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--background-modifier-border);
}
.st-row label:first-child {
  width: 190px;
  flex-shrink: 0;
  color: var(--text-muted);
}
.st-seg {
  display: flex;
  background: var(--interactive-normal);
  border-radius: var(--radius-s);
  padding: 2px;
}
.st-seg button {
  padding: 4px 14px;
  border-radius: var(--radius-s);
  color: var(--text-muted);
}
.st-seg button.is-on {
  background: var(--background-primary);
  color: var(--text-normal);
}
.ab-value {
  color: var(--text-normal);
}
.ab-cohort {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: var(--font-ui-smaller);
  color: var(--text-faint);
}
.ab-upd-status {
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}
.ab-upd-status.is-err {
  color: var(--text-error);
}
.ab-upd-box {
  margin: 8px 0;
  padding: 12px 14px;
  border-radius: var(--radius-m);
  border: 1px solid var(--background-modifier-border);
  background: var(--background-primary);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ab-upd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ab-upd-ver {
  font-weight: 600;
  color: var(--text-normal);
}
.ab-upd-rollout {
  font-family: var(--font-mono);
  font-size: var(--font-ui-smaller);
  color: var(--text-accent);
  background: var(--interactive-accent-hover-alt);
  padding: 1px 6px;
  border-radius: var(--radius-s);
}
.ab-upd-notes {
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
  line-height: 1.5;
  white-space: pre-wrap;
}
.ab-upd-prog {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ab-upd-bar {
  height: 5px;
  border-radius: 3px;
  background: var(--background-modifier-border);
  overflow: hidden;
}
.ab-upd-fill {
  height: 100%;
  background: var(--interactive-accent);
  transition: width var(--anim-fast);
}
.ab-upd-ptext {
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
}
.ab-upd-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ab-select {
  user-select: text;
}
.st-tip {
  color: var(--text-muted);
  padding: 6px 0;
}
.ab-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--link-color);
}
.ab-link:hover {
  color: var(--link-color-hover);
}
</style>
