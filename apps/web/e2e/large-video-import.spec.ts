import { appendFileSync, copyFileSync, statSync, truncateSync } from "node:fs";
import { test, expect } from "@playwright/test";
import type { useProjectStore } from "../src/stores/project-store";
import { FIXTURE_PATH } from "./global-setup";
import { importInput, openEditor } from "./helpers";

type TestWindow = Window & {
  __openreelE2E: { project: typeof useProjectStore };
  filmstripUpdates: { count: number; poster: string | null }[];
};

test("large imports show the first picture before filling the timeline strip", async ({ page }, info) => {
  test.setTimeout(150_000);
  // Add a sparse MP4 free-space box so we exercise the real quick-import
  // threshold without shipping a large fixture or encoding a long clip.
  const file = info.outputPath("large.mp4");
  copyFileSync(FIXTURE_PATH, file);
  const size = statSync(file).size;
  const header = Buffer.alloc(8);
  const padding = 51 * 1024 ** 2;
  header.writeUInt32BE(padding);
  header.write("free", 4);
  appendFileSync(file, header);
  truncateSync(file, size + padding);

  await openEditor(page);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.filmstripUpdates = [];
    const unsubscribe = w.__openreelE2E.project.subscribe(({ project }) => {
      const item = project.mediaLibrary.items.find(m => m.name === "large.mp4");
      const count = item?.filmstripThumbnails?.length ?? 0;
      if (!item || !count || w.filmstripUpdates.at(-1)?.count === count) return;
      w.filmstripUpdates.push({ count, poster: item.thumbnailUrl });
      if (count > 1) unsubscribe();
    });
  });
  await importInput(page).setInputFiles(file);
  const card = page.getByLabel("Select media large.mp4");
  await expect(card).toBeVisible({ timeout: 45_000 });
  await page.waitForFunction(() => ((window as unknown as TestWindow).filmstripUpdates.at(-1)?.count ?? 0) > 1,
    undefined, { timeout: 30_000 });
  const updates = await page.evaluate(() => (window as unknown as TestWindow).filmstripUpdates);
  expect(updates[0].count).toBe(1);
  expect(updates[0].poster).toBeTruthy();
  expect(updates[1].poster).toBe(updates[0].poster);
  expect(updates[1].count).toBeGreaterThanOrEqual(8);
  await expect.poll(() => card.locator("img").first().evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});
