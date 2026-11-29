import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// Tauri 推荐配置：固定端口、失败即退出、按模块分包减小首包体积
export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "chrome110",
    minify: "esbuild",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/force-graph") || id.includes("node_modules/d3-")) {
            return "vendor-graph";
          }
          if (
            id.includes("node_modules/@codemirror/lang-javascript") ||
            id.includes("node_modules/@codemirror/lang-html") ||
            id.includes("node_modules/@codemirror/lang-css") ||
            id.includes("node_modules/@lezer/javascript") ||
            id.includes("node_modules/@lezer/css")
          ) {
            return undefined; // 随动态 import 按需分包，不进首包
          }
          if (id.includes("node_modules/@codemirror") || id.includes("node_modules/@lezer")) {
            return "vendor-cm";
          }
          if (id.includes("node_modules/markdown-it")) {
            return "vendor-md";
          }
          if (id.includes("node_modules/vue") || id.includes("node_modules/pinia")) {
            return "vendor-vue";
          }
        },
      },
    },
  },
});
