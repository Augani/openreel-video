import { expect, test } from "@playwright/test";
import { openEditor } from "./helpers";

for (const kind of ["actions", "context"]) {
  test(`a closed media ${kind} menu cannot delete a clip on the next click`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1050 });
    await openEditor(page);
    const tile = page.getByLabel("Select media three-scenes.mp4", { exact: true });

    // Stretch any exit animation so this test catches input during dismissal
    // even when the host is slow. An already unmounted menu is unaffected.
    await page.addStyleTag({
      content: '[role="menu"][data-state="closed"] { animation-duration: 5s !important; }',
    });
    if (kind === "context") {
      await tile.click({ button: "right" });
    } else {
      await page.getByRole("button", { name: "Media actions for three-scenes.mp4" }).click();
    }
    const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
    await expect(remove).toBeVisible();
    await remove.evaluate(async (el) => {
      await Promise.all(el.closest('[role="menu"]')!.getAnimations().map(a => a.finished));
    });
    const box = await remove.boundingBox();
    if (!box) throw new Error("The Delete command must have a position");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await page.getByRole("menuitem", { name: "Add to timeline", exact: true }).click();
    // A quick second click can be on the timeline directly beneath Delete.
    // Do not wait for the menu to disappear before checking the hit target.
    const blocked = await page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return !hit || hit === document.documentElement || !!hit.closest('[role="menu"]');
    }, { x, y });
    await page.mouse.click(x, y);
    expect(blocked).toBe(false);
    await expect(tile).toBeVisible();
    await expect(page.locator("[data-timeline-clip]")).toHaveCount(2);
  });
}
