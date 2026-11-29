// Exercise the production renderer chunks behind the AI and Inspector panels in a real desktop window.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const requireDesktop = createRequire(new URL("../package.json", import.meta.url));
const { chromium, expect } = createRequire(new URL("../../web/package.json", import.meta.url))("@playwright/test");
const profile = await mkdtemp(path.join(tmpdir(), "openreel-panel-smoke-"));
const executable = process.env.OPENREEL_SMOKE_EXECUTABLE || requireDesktop("electron");
const args = ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--user-data-dir=" + profile];
if (!process.env.OPENREEL_SMOKE_EXECUTABLE) args.push(path.resolve(desktop));
const child = spawn(executable, args, {
  cwd: path.resolve(desktop),
  env: { ...process.env, OPENREEL_SKIP_ONBOARDING: "1" },
  stdio: "ignore",
});
const exited = once(child, "exit");
let browser;
let page;
try {
  let port;
  await expect.poll(async () => {
    if (child.exitCode !== null) throw new Error("Electron exited with code " + child.exitCode);
    const registration = await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    port = Number(registration.split("\n")[0]);
    return port > 0;
  }, { timeout: 60_000 }).toBe(true);
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  const context = browser.contexts()[0];
  await expect.poll(() => {
    page = context.pages().find(window => window.url().startsWith("app://openreel/"));
    return Boolean(page);
  }, { timeout: 45_000 }).toBe(true);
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
  if (browser) console.error("Window URLs", browser.contexts().flatMap(context => context.pages().map(window => window.url())));
  if (page) console.error((await page.locator("body").innerText()).slice(0, 2500));
  throw error;
} finally {
  // The isolated profile contains an unsaved test edit. Terminate this test instance directly.
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await exited;
  await browser?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}
