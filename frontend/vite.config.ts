import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import voskAssets from "./voskAssets.mjs";

// Frontend standalone — connects to backend at http://127.0.0.1:9420
export default defineConfig({
  plugins: [react(), voskAssets()],
  clearScreen: false,
  cacheDir: process.env.YILIAN_E2E_VITE_CACHE_DIR,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      output: {
        manualChunks: {
          tauri: ["@tauri-apps/api/core", "@tauri-apps/api/event"],
          react: ["react", "react/jsx-runtime", "react-dom", "react-router-dom"],
          icons: ["lucide-react"],
          markdown: ["react-markdown", "remark-gfm"],
          lesson: ["./src/components/chat/InteractiveAnswer.tsx"],
        },
      },
    },
  },
});
