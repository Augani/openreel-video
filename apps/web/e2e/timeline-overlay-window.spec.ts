import { expect, test, type Page } from "@playwright/test";
import type { useProjectStore } from "../src/stores/project-store";
import type { useUIStore } from "../src/stores/ui-store";
import { openEditor, setZoom, undo } from "./helpers";

type EditorWindow = Window & { __openreelE2E: { project: typeof useProjectStore; ui: typeof useUIStore } };
const count = 500;
const at = (page: Page, id: string) => page.locator(`[data-timeline-item-id="${id}"]`);
const scrollToRow = (page: Page, index: number) =>
  page.getByTestId("timeline-tracks-scroll").evaluate((node, i) => { node.scrollLeft = i * 300; }, index);

async function seedOverlays(page: Page) {
  await openEditor(page);
  await page.evaluate(n => {
    const { project, ui } = (window as unknown as EditorWindow).__openreelE2E;
    const store = project.getState();
    const titles = store.project.timeline.tracks.find(t => t.name === "Titles")!;
    const title = store.createTextClip(titles.id, 1, "Test", 1)!;
    const box = store.createShapeClip(titles.id, 2.25, "rectangle", 0.6)!;
    const full = project.getState().getFullProject();
    project.getState().loadProject({
      ...full, modifiedAt: full.modifiedAt + 1,
      textClips: Array.from({ length: n }, (_, i) => ({
        ...title, id: "title-" + i, text: "Title " + i, startTime: i * 3 + 1,
      })),
      shapeClips: Array.from({ length: n }, (_, i) => ({
        ...box, id: "box-" + i, startTime: i * 3 + 2.25,
      })),
    });
    ui.getState().clearSelection();
  }, count);
  await setZoom(page, 100);
  await expect(at(page, "title-0")).toBeVisible();
}

test("a thousand overlay bars keep their selection as the timeline scrolls", async ({ page }) => {
  test.setTimeout(150_000);
  await seedOverlays(page);
  const mounted = page.locator('[data-timeline-item-id^="title-"], [data-timeline-item-id^="box-"]');
  await expect(at(page, "box-400")).toHaveCount(0);
  const selected = await page.evaluate(() => {
    const { project, ui } = (window as unknown as EditorWindow).__openreelE2E;
    const p = project.getState().getFullProject();
    ui.getState().selectMultiple([
      ...p.textClips!.map(c => ({ type: "text-clip" as const, id: c.id, trackId: c.trackId })),
      ...p.shapeClips!.map(c => ({ type: "shape-clip" as const, id: c.id, trackId: c.trackId })),
    ]);
    return ui.getState().getSelectedClipIds().length;
  });
  expect(selected).toBe(count * 2);
  await expect(at(page, "title-0")).toHaveAttribute("aria-pressed", "true");
  expect(await mounted.count()).toBeLessThan(60);
  await scrollToRow(page, 400);
  for (const id of ["title-400", "box-400"]) {
    await expect(at(page, id)).toHaveAttribute("aria-pressed", "true");
    await expect(at(page, id)).toBeInViewport();
  }
  await expect(at(page, "title-0")).toHaveCount(0);
  expect(await mounted.count()).toBeLessThan(60);
  await scrollToRow(page, 0);
  await expect(at(page, "title-0")).toHaveAttribute("aria-pressed", "true");
  await expect(at(page, "box-400")).toHaveCount(0);
  expect(await page.evaluate(() =>
    (window as unknown as EditorWindow).__openreelE2E.ui.getState().getSelectedClipIds().length,
  )).toBe(count * 2);
});

test("scrolling an unselected title out of view during a trim preserves the edit and undo", async ({ page }) => {
  test.setTimeout(150_000);
  await seedOverlays(page);
  const title = at(page, "title-0");
  const duration = () => page.evaluate(() => (window as unknown as EditorWindow).__openreelE2E.project.getState()
    .getFullProject().textClips?.find(t => t.id === "title-0")?.duration);
  const handle = title.locator('[data-timeline-trim="right"]');
  await expect(handle).toBeVisible();
  const rect = (await handle.boundingBox())!;
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await expect(title).toHaveAttribute("data-timeline-interacting", "true");
    await scrollToRow(page, 400);
    await expect(at(page, "title-400")).toBeVisible();
    await expect(title).toHaveCount(1);
    await expect(at(page, "box-0")).toHaveCount(0);
    await page.mouse.move(x - 30, y);
  } finally {
    await page.mouse.up();
  }
  await expect.poll(duration).toBeCloseTo(0.7, 1);
  await scrollToRow(page, 0);
  await expect(title).toHaveAttribute("data-timeline-interacting", "false");
  await undo(page);
  await expect.poll(duration).toBeCloseTo(1, 2);
});
