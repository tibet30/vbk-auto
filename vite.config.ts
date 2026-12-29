// 构建可由桌面端相对路径加载的页面，并合并跨页面复用的图标。
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../../dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{
            name: "icons",
            test: /[\\/]lucide-react[\\/]/,
            minShareCount: 2,
            includeDependenciesRecursively: false,
          }],
        },
      },
    },
  },
});
