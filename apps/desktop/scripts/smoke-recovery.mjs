// Exercise a real renderer exit without touching the user's projects or sending a crash report.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const { _electron, expect } = createRequire(new URL("../../web/package.json", import.meta.url))("@playwright/test");
const profile = await mkdtemp(path.join(tmpdir(), "openreel-recovery-"));
const executablePath = process.env.OPENREEL_SMOKE_EXECUTABLE;
const instance = await _electron.launch({
  executablePath: executablePath || createRequire(import.meta.url)("electron"),
  cwd: desktop,
  args: [...(executablePath ? [] : [desktop]), "--user-data-dir=" + profile, "--disable-gpu"],
  env: {
    ...process.env,
    OPENREEL_SKIP_ONBOARDING: "1",
    OPENREEL_CRASH_ENDPOINT: "http://127.0.0.1:1",
    OPENREEL_MCP_ENDPOINT_FILE: path.join(profile, "mcp-endpoint.json"),
  },
  timeout: 90_000,
});
try {
  const ready = () => instance.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().startsWith("app://openreel/"));
    if (!win || win.webContents.isCrashed() || win.webContents.isLoadingMainFrame()) return false;
    win.webContents.setBackgroundThrottling(false);
    return win.webContents.executeJavaScript(
      '!!document.querySelector(\'[data-testid="desktop-app"] button\') && document.body.innerText.trim().length > 10'
    ).catch(() => false);
  });
  await expect.poll(ready, { timeout: 45000 }).toBe(true);
  // Stay open through deferred startup, audio initialization and the updater timer.
  await delay(6500);
  if (!(await ready())) throw new Error("Editor disappeared during startup");
  const id = await instance.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://openreel/"));
    await win.webContents.executeJavaScript('localStorage.setItem("smoke-before-crash","keep")');
    const exited = new Promise(resolve => win.webContents.once("render-process-gone", () => resolve(win.id)));
    win.webContents.forcefullyCrashRenderer();
    return exited;
  });
  console.log("Renderer exited. Waiting for editor recovery.");
  await expect.poll(ready, { timeout: 18000 }).toBe(true);
  const result = await instance.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    return win.webContents.executeJavaScript('localStorage.getItem("smoke-before-crash")');
  }, id);
  expect(result).toBe("keep");
  console.log("Editor recovered in the original window with storage intact.");
  // A JavaScript bootstrap failure leaves a live process with an empty root.
  await instance.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents
    .executeJavaScript('document.getElementById("root").replaceChildren()'), id);
  const fallback = () => instance.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents
    .executeJavaScript('!!document.querySelector("[data-openreel-recovery] button")'), id);
  await expect.poll(fallback, { timeout: 22000 }).toBe(true);
  // Simulate startup finishing on a new root. The old retry panel must
  // disappear without navigation. The new root must still be monitored.
  const replaceRoot = live => instance.evaluate(({ BrowserWindow }, { id, live }) => BrowserWindow.fromId(id).webContents
    .executeJavaScript(`(() => {
      const old = document.getElementById("root");
      const root = old.cloneNode(false);
      if (${live}) root.append(document.createElement("main"));
      old.replaceWith(root);
    })()`), { id, live });
  await replaceRoot(true);
  await expect.poll(fallback, { timeout: 5000 }).toBe(false);
  await replaceRoot(false);
  await expect.poll(fallback, { timeout: 22000 }).toBe(true);
  await instance.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents
    .executeJavaScript('document.querySelector("[data-openreel-recovery] button").click()').catch(() => {}), id);
  await expect.poll(ready, { timeout: 30000 }).toBe(true);
  console.log("Empty root recovery passed. Replacement roots recovered in the original window.");
} finally {
  await instance.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  await rm(profile, { force: true, recursive: true, maxRetries: 5 }).catch(() => undefined);
}
