import { expect, test, type Locator, type Page } from "@playwright/test";
import { openEditor } from "./helpers";

test.use({ viewport: { width: 1920, height: 1050 } });

test.beforeEach(async ({ page }) => {
  await openEditor(page);
  // A busy compositor can leave the dismissing surface over the editor.
  // Extend existing exit animations only, without adding one to a fixed menu.
  await page.addStyleTag({
    content: '[role="menu"][data-state="closed"] { animation-duration: 5s !important; }',
  });
});

async function commandPoint(command: Locator) {
  await expect(command).toBeVisible();
  await command.evaluate(async (el) => {
    const menu = el.closest('[role="menu"]')!;
    await Promise.all(menu.getAnimations().map((animation) => animation.finished));
  });
  const box = await command.boundingBox();
  if (!box) throw new Error("Expected a visible command");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function hitsClosedMenu(page: Page, point: { x: number; y: number }) {
  // Check the first hit immediately. Waiting for an actionable target here
  // would allow the animation to finish before the check.
  return page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit?.closest('[role="menu"][data-state="closed"]');
  }, point);
}

test("a second click beneath a dismissed media context menu cannot delete the source", async ({ page }) => {
  const tile = page.getByLabel("Select media three-scenes.mp4", { exact: true });
  await tile.click({ button: "right" });
  const point = await commandPoint(page.getByRole("menuitem", { name: "Delete", exact: true }));
  await page.getByRole("menuitem", { name: "Add to timeline", exact: true }).click();
  const blocked = await hitsClosedMenu(page, point);
  await page.mouse.click(point.x, point.y);
  expect(blocked).toBe(false);
  await expect(tile).toBeVisible();
  await expect(page.locator("[data-timeline-clip]")).toHaveCount(2);
});

test("closing Quick export with the keyboard releases its preset hit targets", async ({ page }) => {
  await page.getByRole("menubar", { name: "Application menu" }).getByText("File", { exact: true }).click();
  const trigger = page.getByRole("menuitem", { name: "Quick export", exact: true });
  await trigger.focus();
  await page.keyboard.press("ArrowRight");
  const presets = page.getByRole("menu", { name: "Quick export", exact: true });
  const point = await commandPoint(presets.getByRole("menuitem").first());
  await page.keyboard.press("ArrowLeft");
  expect(await hitsClosedMenu(page, point)).toBe(false);
  await expect(trigger).toBeFocused();
  await expect(presets).toHaveCount(0);
});
