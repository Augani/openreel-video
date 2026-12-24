import { expect, test } from "@playwright/test";
import { press, redo, undo } from "./helpers";

test("one online visit can open an editable timeline offline", async ({ page, context }) => {
  test.skip(!process.env.OPENREEL_E2E_DIST, "The development server does not register the worker.");
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
  });
  // Routing disables Chromium's HTTP cache. Only the application's own cache
  // should keep the second navigation working.
  await page.route("**/*", (route) => route.continue());
  await page.goto("/");
  const create = page.getByRole("button", { name: "Create Horizontal project" });
  const ruler = page.locator("[data-timeline-ruler]").first();
  await create.click();
  await expect(ruler).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  // Include modules still downloading when the ruler first appeared.
  await page.waitForLoadState("networkidle");

  const missingAssets = () => page.evaluate(async () => {
    const urls = performance.getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((url) => url.startsWith(location.origin + "/assets/") && /\.(js|css)$/.test(url));
    const keys = await caches.keys();
    const entries = await Promise.all(keys.map(async (key) => {
      const cache = await caches.open(key);
      return (await cache.keys()).map((request) => request.url);
    }));
    const stored = new Set(entries.flat());
    return urls.filter((url) => !stored.has(url));
  });
  await expect.poll(missingAssets, { timeout: 20_000 }).toEqual([]);

  await context.setOffline(true);
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(create).toBeVisible();
  await create.click();
  await expect(ruler).toBeVisible();
  const marker = page.getByTestId("ruler-marker").first();
  await press(page, "m");
  await expect(marker).toBeAttached();
  const id = await marker.getAttribute("data-marker-id");
  expect(id).toBeTruthy();
  await undo(page);
  await expect(marker).not.toBeAttached();
  await redo(page);
  await expect(marker).toHaveAttribute("data-marker-id", id!);
});
