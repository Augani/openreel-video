import { defineConfig } from "vite";
import { startupRecovery } from "./vite-plugins/startup-recovery";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "path";
import { stripFfmpegPlugin } from "./vite-plugins/strip-ffmpeg";
import { pruneFontsPlugin } from "./vite-plugins/prune-fonts";
import { desktopPreloadPlugin } from "./vite-plugins/desktop-preload";
import { desktopUiChunk } from "./vite-plugins/desktop-ui-chunks";
import { ortRuntimePlugin } from "./vite-plugins/ort-runtime";

const isDesktop = process.env.OPENREEL_DESKTOP === "1";
const workerRevision = createHash("sha256")
  .update(readFileSync(path.resolve(__dirname, "public/sw.js")))
  .digest("hex")
  .slice(0, 16);

function desktopHtmlPlugin() {
  return {
    name: "openreel-desktop-html",
    transformIndexHtml(html: string) {
      if (!isDesktop) return html;
      let out = html
        .replace(/href="\/favicon\.svg"/g, 'href="./favicon.svg"')
        .replace(/href="\/manifest\.json"/g, 'href="./manifest.json"')
        .replace(/href="\/icons\/icon-192\.png"/g, 'href="./icons/icon-192.png"');
      out = out.replace(
        /<link rel="preconnect"[^>]*>\s*/g,
        "",
      );
      out = out.replace(
        /<link href="https:\/\/fonts\.googleapis\.com[^>]*>\s*/g,
        '<link href="./fonts/google-fonts.css" rel="stylesheet" />',
      );
      return out;
    },
  };
}

export default defineConfig({
  base: isDesktop ? "./" : "/",
  define: {
    "import.meta.env.OPENREEL_DESKTOP_BUILD": JSON.stringify(isDesktop),
    "import.meta.env.OPENREEL_SW_REVISION": JSON.stringify(workerRevision),
  },
  plugins: [react(), !isDesktop && startupRecovery(), desktopHtmlPlugin(), stripFfmpegPlugin(isDesktop), pruneFontsPlugin(isDesktop), desktopPreloadPlugin(isDesktop), ortRuntimePlugin()],
  assetsInclude: ["**/*.wasm"],
  resolve: {
    // onnxruntime-web's own switch for "do not bundle the .wasm": every ONNX user fetches the one runtime under ort/ instead.
    conditions: ["onnxruntime-web-use-extern-wasm"],
    dedupe: ["react", "react-dom"],
    alias: {
      ...(isDesktop ? { "./lazy-tool-groups": path.resolve(__dirname, "../../packages/agent/src/tool-groups.desktop.ts") } : {}),
      // Profiling aid (perf-harness): React's profiling renderer populates fiber.actualDuration.
      ...(process.env.OPENREEL_REACT_PROFILING === "1"
        ? { "react-dom/client": path.resolve(__dirname, "./node_modules/react-dom/profiling") }
        : {}),
      react: path.resolve(__dirname, "./node_modules/react"),
      "react-dom": path.resolve(__dirname, "./node_modules/react-dom"),
      "@": path.resolve(__dirname, "./src"),
      "@openreel/i18n/react": path.resolve(__dirname, "../../packages/i18n/src/react.ts"),
      "@openreel/i18n/translate": path.resolve(__dirname, "../../packages/i18n/src/translate.ts"),
      "@openreel/i18n": path.resolve(__dirname, "../../packages/i18n/src"),
      "@openreel/core": path.resolve(__dirname, "../../packages/core/src"),
      "@openreel/collab": path.resolve(__dirname, "../../packages/collab/src"),
      "@openreel/agent": path.resolve(__dirname, "../../packages/agent/src"),
      "@openreel/ui": path.resolve(__dirname, "../../packages/ui/src"),
    },
  },
  worker: { format: "es" },
  optimizeDeps: {
    exclude: ["@ffmpeg/ffmpeg", "@ffmpeg/util", "@ffmpeg/core", "@ffmpeg/core-mt"],
  },
  build: {
    target: "esnext",
    // Profiling aid (perf-harness): keep component names readable in CPU profiles.
    minify: process.env.OPENREEL_NO_MINIFY === "1" ? false : undefined,
    rollupOptions: {
      output: {
        // Each desktop chunk costs an app:// request. Still coalesce small helpers, but
        // keep the larger editor groups separate. At 70 KB Rollup folded shaders, RAW
        // development and scene detection into the welcome screen after adding Auto Zoom.
        ...(isDesktop ? { experimentalMinChunkSize: 40_000 } : {}),
        manualChunks: (id) => {
          // The web registry awaits the export tools at module load. If Rollup moves
          // their shared request parser into that registry, both wait for each other
          // and the first chat request never starts. Desktop loads the groups statically.
          if (!isDesktop && id.endsWith("/packages/agent/src/export-options.ts")) return "agent-export-options";
          // Full dictionaries are lazy. Without a boundary the desktop chunk merger can put a
          // different language in each of the native export, recovery and editor chunks.
          if (isDesktop) {
            const locale = id.match(/\/packages\/i18n\/src\/([a-z]{2}(?:-[A-Z]{2})?)\.(?:json|ts)$/);
            if (locale) return `locale-${locale[1]}`;
          }
          // Exact package match: a prefix test also caught react-markdown / react-syntax-highlighter, and Rollup then pulled
          // their whole dependency trees (unified, micromark, highlight.js, ~100 KB gzip) into the chunk every page preloads.
          if (/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return "react";
          if (id.includes("node_modules/zustand")) return "zustand";
          if (id.includes("node_modules/three")) return "three";
          // The class-name helpers shared by every ui component stay with react: otherwise Rollup moves them into ui-components,
          // which then imports the entry chunk back (a cycle) or the entry imports the ui chunk for them.
          if (isDesktop && (id.includes("node_modules/clsx") || id.includes("node_modules/tailwind-merge") || id.includes("node_modules/class-variance-authority") || id.endsWith("/packages/ui/src/lib/utils.ts"))) return "react";
          if (isDesktop) {
            const ui = desktopUiChunk(id);
            if (ui) return ui;
          }
          if (id.includes("node_modules/@radix-ui")) return "radix";
          // Icons are shared by the welcome screen, the editor and a dozen lazy dialogs, so Rollup
          // gave each shared icon its own ~400 byte chunk (20+ requests, 8 of them on the welcome
          // path, each a round trip through the desktop protocol handler). One chunk, one request.
          // Desktop only: over HTTP/2 the tiny chunks are cheap, so the web build keeps its smaller
          // initial closure (bundle-budgets.json).
          if (isDesktop && id.includes("node_modules/lucide-react")) return "icons";
          // Cache playback, export and frame inspection share this small, dependency-free module.
          // Keep it separate so merging those paths cannot pull the plugin manager and editor
          // controls into the desktop welcome screen.
          if (isDesktop && id.endsWith("/packages/core/src/video/frame-time.ts")) return "sequence-timing";
          // Opening captions without a project prompts for a destination.
          // Keep that lazy root separate so Rollup cannot merge its dialog
          // and the editor's Radix controls into the desktop welcome screen.
          if (isDesktop && id.endsWith("/services/which-project-prompt.tsx")) return "which-project-prompt";
          // Desktop: multicam-workflow is shared by the lazy multicam panel and the agent bridge but is
          // only ~13 KB, so experimentalMinChunkSize folded it into the chunk that also holds the desktop
          // shell's WindowControls, and the welcome screen then statically imported the whole export
          // engine through it. A chunk of its own keeps the shell's closure small.
          if (isDesktop && id.includes("/components/editor/inspector/multicam-workflow")) return "multicam-workflow";
          // The media queue is shared by the asset panel and chat. Letting Rollup
          // coalesce it shifts the audio selector and its Radix dependencies
          // into the welcome screen. Keep the queue with the editor requests.
          if (isDesktop && id.endsWith("/services/import-batch-queue.ts")) return "media-import-queue";
          // The import dialog and watch folders share proxy presets. Keep these and
          // their desktop ingest helpers off the welcome screen until import.
          if (isDesktop && id.endsWith("/packages/core/src/media/ingest-presets.ts")) return "ingest-presets";
          // Desktop: Vite's dynamic-import helper (__vitePreload) is imported by every chunk that has a dynamic import. Left to Rollup
          // it lands in whichever manual chunk happens to contain a module with a dynamic import (it was the agent text tools chunk,
          // then the three.js renderers), and the whole app, the entry first, then statically imports that chunk for the helper.
          // It is tiny and has no dependencies, so it lives with react, which every page loads first anyway.
          if (isDesktop && id.includes("vite/preload-helper")) return "react";
          // Desktop: the two three.js renderers are lazy (dynamic imports, used only by a 3D layer or text), but
          // experimentalMinChunkSize folded them into the shared engine chunk, which then statically imported
          // the 960 KB three chunk: ~18 ms of compile on every editor open for code a 2D project never runs.
          if (isDesktop && /\/(?:packages\/core\/src\/(?:motion\/motion|video\/overlay)-three-renderer|apps\/web\/src\/components\/editor\/preview\/threejs-layer-renderer)\.ts$/.test(id)) return "three-renderers";
          // Keep shared geometry and mask math together. The 2D engines need
          // these helpers without pulling in the three.js renderers.
          if (isDesktop && /\/packages\/core\/src\/(?:graphics\/shape-path|motion\/motion-object-sampling|motion\/motion-render-quality|video\/clip-iris|video\/object-mask\/raster-ops)\.ts$/.test(id)) return "render-geometry";
        },
      },
    },
  },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
