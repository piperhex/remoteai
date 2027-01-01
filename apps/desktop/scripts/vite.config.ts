import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { workspaceI18nAlias } from '../../../scripts/workspaceI18nAlias';
import { boardsPlugin } from '../../../shared/boards/boardsPlugin';
import { notesPlugin } from '../../../shared/notes/notesPlugin';
import { workbookPlugin } from '../../../shared/workbooks/workbookPlugin';
import { imageEditorPlugin } from '../../../shared/chat/imageEditorPlugin';
import { fontSizePlugin } from '../../../shared/appearance/fontSizePlugin';
import { pdfAssetsPlugin } from '../../../shared/file-preview/pdfAssetsPlugin';
import { officeAssetsPlugin } from '../../../shared/file-preview/office/officeAssetsPlugin';

export default defineConfig({
  plugins: [react(), notesPlugin(), workbookPlugin(new URL('../../../packages/xlsx-viewer/', import.meta.url)),
    boardsPlugin(new URL('../../../packages/excalidraw/', import.meta.url)),
    imageEditorPlugin(), pdfAssetsPlugin(), officeAssetsPlugin(new URL('../../../packages/ppt/', import.meta.url))],
  css: { postcss: { plugins: [fontSizePlugin()] } },
  clearScreen: false,
  resolve: { alias: [workspaceI18nAlias], dedupe: ['react', 'react-dom', 'antd', 'antd-mobile', '@ant-design/cssinjs'] },
  optimizeDeps: { include: ['pdfjs-dist/legacy/build/pdf.mjs'] },
  server: {
    // Cargo artifacts and test output are not frontend inputs. Avoid expensive
    // recursive watchers when browser fixtures run in a native build workspace.
    // Ignore temporary roots as well as their children. Reading a short-lived Windows junction can fail
    // before the watcher gets a chance to apply the child filter.
    watch: { ignored: [
      '**/src-tauri/target/**', '**/src-tauri/.tmp*', '**/src-tauri/.tmp*/**', '**/.codex-tmp/**', '**/.worktrees/**',
    ] },
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    rollupOptions: {
      input: {
        main: "index.html", quickMenu: "quick-menu.html", loungeTray: "lounge-tray.html", taskPet: "task-pet.html",
        androidDisplay: "android-display.html",
      },
      output: {
        // Only these classic scripts run in sandboxed documents with an opaque origin.
        assetFileNames: ({ originalFileNames, names }) => {
          if (originalFileNames.some(name => name.endsWith("/@remoteai/mind-elixir/runtime.js"))) {
            return "assets/mind-map/[name]-[hash].[ext]";
          }
          if (names.some(name => /^office-(docx|pptx|presentation)\.js$/.test(name))) {
            return "assets/office/[name]-[hash].[ext]";
          }
          return "assets/[name]-[hash].[ext]";
        },
      },
    },
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
});
