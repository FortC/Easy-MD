import { defineStore } from "pinia";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../ipc/tauri";
import { useSettingsStore } from "./settings";
import { useEditorStore } from "./editor";
import type {
  UpdateApplyResult,
  UpdateCheckResult,
  UpdateClientInfo,
  UpdateProgressPayload,
} from "../types";

let unlistenProgress: (() => void) | null = null;

export const useUpdaterStore = defineStore("updater", {
  state: () => ({
    info: null as UpdateClientInfo | null,
    result: null as UpdateCheckResult | null,
    checking: false,
    applying: false,
    progress: null as UpdateProgressPayload | null,
    error: null as string | null,
    lastResult: null as UpdateApplyResult | null,
  }),
  getters: {
    hasUpdate: (s) => Boolean(s.result?.has_update),
  },
  actions: {
    async init() {
      try {
        this.info = await api.getUpdateClientInfo();
      } catch {
        /* 忽略 */
      }
      if (!unlistenProgress) {
        try {
          unlistenProgress = await api.onUpdateProgress((p) => {
            this.progress = p;
          });
        } catch {
          /* 忽略 */
        }
      }
    },

    async check(silent = false) {
      if (this.checking || this.applying) return;
      const settings = useSettingsStore();
      this.checking = true;
      if (!silent) this.error = null;
      try {
        const res = await api.checkAppUpdate(settings.data.update_channel);
        this.result = res;
        this.error = null;
      } catch (e) {
        if (!silent) this.error = String(e);
      } finally {
        this.checking = false;
      }
    },

    async applyUpdate() {
      if (this.applying) return;
      const settings = useSettingsStore();
      const editor = useEditorStore();
      this.applying = true;
      this.error = null;
      this.progress = {
        phase: "scanning",
        done: 0,
        total: 0,
        downloaded_bytes: 0,
        reused_bytes: 0,
        total_bytes: this.result?.total_size ?? 0,
        percent: 2,
      };
      try {
        // 应用更新重启前，确保所有标签页未保存内容先落盘
        if (editor.hasAnyDirty) await editor.saveAll();
        const res = await api.applyAppUpdate(settings.data.update_channel);
        this.lastResult = res;
        if (res.mode === "incremental_restart") {
          // 后台原子替换脚本已拉起，退出当前窗口完成替换并自动重启
          await getCurrentWindow().destroy();
        } else if (res.mode === "manual_installer" && res.installer_url) {
          window.open(res.installer_url, "_blank");
        }
      } catch (e) {
        this.error = String(e);
      } finally {
        this.applying = false;
      }
    },
  },
});
