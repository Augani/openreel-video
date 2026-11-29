// Exercise the production renderer chunks behind the AI and Inspector panels in a real desktop window.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const requireDesktop = createRequire(new URL("../package.json", import.meta.url));
const { _electron, expect } = createRequire(new URL("../../web/package.json", import.meta.url))("@playwright/test");
const profile = await mkdtemp(path.join(tmpdir(), "openreel-panel-smoke-"));
let app;
try {
  app = await _electron.launch({
    executablePath: process.env.OPENREEL_SMOKE_EXECUTABLE || requireDesktop("electron"),
    cwd: path.resolve(desktop),
    args: [...(process.env.OPENREEL_SMOKE_EXECUTABLE ? [] : [path.resolve(desktop)]), "--user-data-dir=" + profile],
    env: { ...process.env, OPENREEL_SKIP_ONBOARDING: "1" },
    timeout: 90_000,
  });
  await expect.poll(() => app.windows().some(window => window.url().startsWith("app://openreel/")), { timeout: 45_000 }).toBe(true);
  const page = app.windows().find(window => window.url().startsWith("app://openreel/"));
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    localStorage.setItem("openreel.language", "en");
  });
  await page.reload();
  await page.getByRole("button", { name: /Horizontal/ }).click({ timeout: 60_000 });
  await page.locator('[data-tour="assets"] input[type="file"]').setInputFiles(path.join(desktop, "resources/samples/practice-cells.mp4"));
  await page.getByRole("button", { name: "Media actions for practice-cells.mp4" }).click();
  await page.getByRole("menuitem", { name: "Add to timeline" }).click();
  await page.getByRole("button", { name: "Match Video" }).click({ timeout: 3000 }).catch(() => {});
  await page.getByRole("button", { name: /Select clip practice-cells/ }).first().click();
  await expect(page.locator('.workspace-inspector-tab-stack[data-clip-type="video"]')).toBeVisible({ timeout: 15_000 });
  await page.getByRole("menuitem", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: "AI assist", exact: true }).click();
  await expect(page.getByText("Edit by chatting", { exact: true })).toBeVisible({ timeout: 15_000 });
  console.log("Desktop AI assistant and video clip Inspector loaded.");
} catch (error) {
  const page = app?.windows().find(window => window.url().startsWith("app://openreel/"));
  if (app) console.error("Electron state", await app.evaluate(({ app, BrowserWindow }) => ({ ready: app.isReady(), version: app.getVersion(), root: app.getAppPath(), windows: BrowserWindow.getAllWindows().map(w => ({ title: w.getTitle(), url: w.webContents.getURL() })) })).catch(String));
  if (page) console.error((await page.locator("body").innerText()).slice(0, 2500));
  throw error;
} finally {
  // This isolated QA profile has an unsaved fixture project. Bypass the interactive quit dialog.
  if (app) {
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
    }).catch(() => {});
    await app.close().catch(() => {});
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 500 });
}
