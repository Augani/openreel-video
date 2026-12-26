import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { clipsOf, openEditor, readState } from "./helpers";

const core = createRequire(new URL("../../../packages/core/package.json", import.meta.url));
test.use({ serviceWorkers: "block" });

test("separating audio retries a shortened HTTP 200 FFmpeg download before compiling it", async ({ page }) => {
  const js = core.resolve("@ffmpeg/core/dist/esm/ffmpeg-core.js");
  const wasm = core.resolve("@ffmpeg/core/dist/esm/ffmpeg-core.wasm");
  const headers = { "access-control-allow-origin": "*" };
  let downloads = 0;
  let scripts = 0;
  const loadErrors: string[] = [];
  page.on("console", message => {
    if (message.text().includes("[FFmpeg] Load error:")) loadErrors.push(message.text());
  });
  await page.route("https://unpkg.com/@ffmpeg/core@*/dist/esm/ffmpeg-core.*", async route => {
    if (route.request().url().endsWith(".js")) {
      scripts++;
      return route.fulfill({ path: js, contentType: "text/javascript", headers });
    }
    downloads++;
    // A proxy can return a prefix with a perfectly consistent Content-Length.
    // A successful response alone does not mean we received the entire module.
    const bytes = readFileSync(wasm);
    const body = downloads < 3 ? bytes.subarray(0, 65_880) : bytes;
    await route.fulfill({ status: 200, contentType: "application/wasm", headers, body });
  });
  await openEditor(page);
  const [clip] = clipsOf(await readState(page), "Main");
  const result = await page.evaluate(
    id => (window as unknown as { __openreelE2E: { project: { getState(): { separateAudio(id: string): Promise<{ success: boolean }> } } } })
      .__openreelE2E.project.getState().separateAudio(id),
    clip.id,
  );
  expect(result.success, JSON.stringify(result)).toBe(true);
  expect(downloads).toBe(3);
  expect(scripts).toBe(1);
  expect(loadErrors).toEqual([]);
  expect(clipsOf(await readState(page), "Dialogue")).toHaveLength(1);
});
