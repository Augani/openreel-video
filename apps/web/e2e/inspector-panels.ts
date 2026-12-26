import { expect, type Locator, type Page } from "@playwright/test";
import { clickClip } from "./helpers";

export async function expandPanel(button: Locator): Promise<void> {
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) === "false") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");

  // A child can have a stable bounding box while its parent is still growing.
  // Scrolling it into view then moves the hit target during the click. Wait
  // for the collapsible to return to its natural height before going deeper.
  await expect.poll(() => button.evaluate((trigger) => {
    const body = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
    return !!body && (!body.style.height || body.style.height === "auto") &&
      getComputedStyle(body).opacity === "1" && body.clientHeight > 0;
  }), { message: `Wait for the panel controlled by ${button} to finish opening` }).toBe(true);
}

/** Reveal the first mask without toggling a panel that is already open. */
export async function openMasking(page: Page, clipId?: string): Promise<void> {
  if (clipId) await clickClip(page, clipId);
  await expandPanel(page.getByRole("button", { name: /^(Expand|Collapse) Effects · \d+ section$/ }));
  await expandPanel(page.getByRole("button", { name: /^(Expand|Collapse) Masking section$/ }));
  await expandPanel(page.getByRole("button", { name: /^(Expand|Collapse) mask$/ }).first());
}
