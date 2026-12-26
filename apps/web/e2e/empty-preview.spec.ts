import { expect, test } from "@playwright/test";
import type { useProjectStore } from "../src/stores/project-store";
import { seek } from "./helpers";
import type { useEngineStore } from "../src/stores/engine-store";

type Editor = Window & {
  __openreelE2E: { project: typeof useProjectStore; engine: typeof useEngineStore };
};

test.use({ locale: "en-US" });

test("a blank Program monitor paints directly and swaps cleanly to a title and back", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (args[0] === "Import media to get started") {
        const { dataset } = this.canvas;
        dataset.promptPaints = String(Number(dataset.promptPaints ?? 0) + 1);
        dataset.promptStyle = JSON.stringify([args[1], args[2], this.font, this.textAlign, this.fillStyle]);
      }
      paint.apply(this, args);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Horizontal/ }).click();
  const program = page.locator('canvas[aria-label^="Program frame"]');
  await program.waitFor({ timeout: 60_000 });
  const pixels = () => program.evaluate((node: HTMLCanvasElement) => {
    const ctx = node.getContext("2d")!;
    const { data } = ctx.getImageData(0, 0, node.width, node.height);
    let ink = 0, green = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) ink++;
      if (data[i + 1] > data[i] + 90 && data[i + 1] > data[i + 2] + 90) green++;
    }
    return { ink, green, prompts: Number(node.dataset.promptPaints ?? 0), style: node.dataset.promptStyle };
  });
  const empty = await pixels();
  expect(empty.ink).toBeGreaterThan(50);
  expect(empty.prompts).toBeGreaterThan(0);
  await page.waitForFunction(() => !!(window as unknown as Editor).__openreelE2E.engine.getState().titleEngine);
  const id = await page.evaluate(() => {
    const store = (window as unknown as Editor).__openreelE2E.project.getState();
    const track = store.project.timeline.tracks.find(t => t.name === "Titles")!;
    return store.createTextClip(track.id, 0, "First title", 3, { color: "#00ff00", fontSize: 120 })!.id;
  });
  await expect.poll(async () => (await pixels()).green).toBeGreaterThan(100);
  const withTitle = await pixels();
  // The title ends here. An inactive title must not turn an edit back
  // into a blank-project prompt.
  await seek(page, 3);
  await expect.poll(async () => (await pixels()).ink).toBe(0);
  expect((await pixels()).prompts).toBe(withTitle.prompts);
  await seek(page, 0);
  await expect.poll(async () => (await pixels()).green).toBeGreaterThan(100);
  await page.evaluate(clipId =>
    (window as unknown as Editor).__openreelE2E.project.getState().deleteTextClip(clipId), id);
  await expect.poll(async () => (await pixels()).prompts).toBeGreaterThan(withTitle.prompts);
  const cleared = await pixels();
  // Canvas readback can change antialiasing. Compare placement and style
  // independently of how the browser rasterizes the glyph edges.
  expect(cleared.style).toBe(empty.style);
  expect(cleared.green).toBe(0);
  expect(cleared.ink).toBeGreaterThan(50);
});
