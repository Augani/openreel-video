import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transformWithEsbuild, type Plugin } from "vite";

/** Run before the browser discovers the built web entry, even on a first visit. */
export function startupRecovery(): Plugin {
  return {
    name: "openreel-startup-recovery",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      async handler(html, ctx) {
        if (ctx.path !== "/index.html") return;
        const source = join(__dirname, "../src/startup-recovery.ts");
        const { code } = await transformWithEsbuild(readFileSync(source, "utf8"), source, {
          loader: "ts", format: "iife", minify: true, target: "es2020", sourcemap: false,
        });
        const entry = /<script (?=[^>]*type="module")(?=[^>]*src="\/assets\/[^"]+\.js")/;
        if (!entry.test(html)) throw new Error("Could not locate the OpenReel web entry.");
        return html.replace(entry, () => "<script>" + code + "</script>\n    <script data-openreel-entry ");
      },
    },
  };
}
