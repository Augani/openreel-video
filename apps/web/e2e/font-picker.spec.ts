import path from "node:path";
import { expect, test } from "@playwright/test";
import type { useEngineStore } from "../src/stores/engine-store";
import type { useProjectStore } from "../src/stores/project-store";
import type { useUIStore } from "../src/stores/ui-store";

interface EditorWindow {
  __openreelE2E: { engine: typeof useEngineStore; project: typeof useProjectStore; ui: typeof useUIStore };
  fontQueries: number;
}

test("large font libraries, explicit downloads and a single title edit", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    const editor = window as unknown as EditorWindow;
    editor.fontQueries = 0;
    Object.defineProperty(window, "queryLocalFonts", { value: async () => {
      editor.fontQueries++;
      return Array.from({ length: 4000 }, (_, index) => ({ family: "Device " + String(index).padStart(4, "0") }));
    } });
  });
  const contacts: string[] = [];
  const headers = { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" };
  await page.context().route("https://fonts.googleapis.com/**", async route => {
    contacts.push(new URL(route.request().url()).hostname);
    await route.fulfill({ headers, contentType: "text/css", body: "@font-face{font-family:'Check Type';src:url(https://fonts.gstatic.com/s/check/font.woff2)}" });
  });
  await page.context().route("https://fonts.gstatic.com/**", async route => {
    contacts.push(new URL(route.request().url()).hostname);
    await route.fulfill({ headers, contentType: "font/woff2", path: path.resolve("public/fonts/fraunces-semibold-latin.woff2") });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Horizontal/ }).click();
  await page.locator('canvas[aria-label^="Program frame"]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => !!(window as unknown as EditorWindow).__openreelE2E?.engine.getState().titleEngine);
  const id = await page.evaluate(() => {
    const { project, ui } = (window as unknown as EditorWindow).__openreelE2E;
    const store = project.getState();
    const track = store.project.timeline.tracks.find(t => t.name === "Titles") ?? store.project.timeline.tracks[0];
    const clip = store.createTextClip(track.id, 0, "Ocean drive", 5, { fontFamily: "Inter", fontSize: 130 })!;
    ui.getState().selectMultiple([{ type: "text-clip", id: clip.id, trackId: track.id }]);
    return clip.id;
  });
  const current = () => page.evaluate(clipId =>
    (window as unknown as EditorWindow).__openreelE2E.project.getState().getTextClip(clipId)?.style.fontFamily, id);
  const queries = () => page.evaluate(() => (window as unknown as EditorWindow).fontQueries);
  const trigger = page.getByRole("combobox", { name: "Font family" });
  await expect(trigger).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  const fontRequests: string[] = [];
  page.on("request", request => {
    if (request.resourceType() === "font") fontRequests.push(new URL(request.url()).pathname);
  });
  await trigger.press("ArrowDown");
  const search = page.getByRole("searchbox", { name: "Search fonts" });
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Pin Poppins" }).click();
  await expect(page.getByRole("option", { name: "Poppins" })).toHaveCount(1);
  expect(await current()).toBe("Inter");
  expect(await queries()).toBe(0);
  await page.getByRole("button", { name: "Show installed fonts" }).click();
  await search.fill("Device ");
  await search.press("End");
  await expect(page.getByRole("option", { name: "Device 3999" })).toBeInViewport();
  expect(await page.getByRole("option").count()).toBeLessThan(30);
  expect(await queries()).toBe(1);
  expect(contacts).toEqual([]);
  await search.fill("Check Type");
  await expect(page.getByRole("button", { name: "Download Check Type" })).toBeVisible();
  expect(contacts).toEqual([]);
  expect(fontRequests).toHaveLength(0);
  await page.getByRole("button", { name: "Download Check Type" }).click();
  const saved = page.getByRole("option", { name: "Check Type" });
  await expect(saved).toBeVisible();
  expect(contacts).toEqual(["fonts.googleapis.com", "fonts.gstatic.com"]);
  expect(await current()).toBe("Inter");
  await saved.click();
  await expect.poll(current).toBe("Check Type");
  await trigger.click();
  await page.getByRole("button", { name: "Recent" }).click();
  await expect(saved).toHaveAttribute("aria-selected", "true");
  await search.press("Escape");
  await expect(search).toBeHidden();
  await page.evaluate(() => (window as unknown as EditorWindow).__openreelE2E.project.getState().undo());
  await expect.poll(current).toBe("Inter");
});
