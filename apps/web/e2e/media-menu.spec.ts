import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { clickClip, clipLocator, clipsOf, openEditor, readState } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 } });

test("a closing media menu cannot delete the source on the next timeline click", async ({ page }) => {
  // At this size the Delete row used to overlap the centre of the new clip.
  // Stretch only an existing exit animation to reproduce a busy compositor.
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = '[data-radix-menu-content][data-state="closed"] { animation-duration: 10s !important; }';
      document.head.append(style);
    }, { once: true });
  });
  await openEditor(page, fileURLToPath(new URL("./fixtures/real-interview.mp4", import.meta.url)));
  const [clip] = clipsOf(await readState(page), "Main");
  // Use a real pointer click. Waiting for the locator to become actionable
  // would hide a menu that can still intercept a user's first selection.
  await clickClip(page, clip.id);
  await expect(page.getByLabel("Select media real-interview.mp4")).toBeVisible();
  await expect(clipLocator(page, clip.id)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("tab", { name: "Color", exact: true })).toBeVisible();
});

test("pressing a preview submenu item keeps focus until the selection is made", async ({ page }) => {
  await openEditor(page);
  const canvas = page.getByLabel("Preview canvas", { exact: true });
  await page.locator('canvas[aria-label^="Program frame"]').first().click();
  await expect(canvas).toBeFocused();

  const openChoices = async () => {
    await page.getByRole("button", { name: "Preview options" }).click();
    await page.getByTestId("sequence-color-space-trigger").click();
  };
  await openChoices();
  const option = page.getByTestId("sequence-color-space-rec2020");
  await option.hover();
  await page.mouse.down();
  try {
    // A portaled menu still bubbles through the preview in React. The canvas
    // used to steal focus here and unmount the option before pointerup.
    await expect(option).toBeFocused();
  } finally {
    await page.mouse.up();
  }
  await expect(option).toBeHidden();
  await openChoices();
  await expect(option).toHaveAttribute("aria-checked", "true");
});
