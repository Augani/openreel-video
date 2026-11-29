// Drive the packaged renderer through its Electron WebContents, including on Windows hosted runners.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const desktop = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const requireDesktop = createRequire(new URL("../package.json", import.meta.url));
const { _electron, expect } = createRequire(new URL("../../web/package.json", import.meta.url))("@playwright/test");
const profile = await mkdtemp(path.join(tmpdir(), "openreel-panel-smoke-"));
const packaged = process.env.OPENREEL_SMOKE_EXECUTABLE;
const app = await _electron.launch({
  executablePath: packaged || requireDesktop("electron"),
  cwd: desktop,
  args: [...(packaged ? [] : [desktop]), "--user-data-dir=" + profile],
  env: { ...process.env, OPENREEL_SKIP_ONBOARDING: "1" },
  timeout: 90_000,
});

async function inEditor(expression) {
  return app.evaluate(({ BrowserWindow }, js) => {
    const contents = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://openreel/"))?.webContents;
    return contents ? contents.executeJavaScript(js, true) : null;
  }, expression);
}

async function clickControl(selector, name, prefix = false) {
  const spec = JSON.stringify({ selector, name, prefix });
  await expect.poll(() => inEditor(`(() => {
    const { selector, name, prefix } = ${spec};
    const control = [...document.querySelectorAll(selector)].find(el => {
      const label = (el.getAttribute("aria-label") || el.textContent || "").trim();
      return el.getClientRects().length && (prefix ? label.startsWith(name) : label === name);
    });
    if (!control) return false;
    control.scrollIntoView({ block: "nearest" });
    for (const type of ["pointerdown","mousedown","pointerup","mouseup","click"]) {
      const EventClass = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      control.dispatchEvent(new EventClass(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    }
    return true;
  })()`), { message: "Open " + name, timeout: 25_000 }).toBe(true);
}
try {
  await expect.poll(() => inEditor("document.readyState"), { timeout: 60_000 }).toBe("complete");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://openreel/"));
    win.show();
    win.focus();
    // Hosted Windows runs can leave the desktop occluded even after focus.
    win.webContents.setBackgroundThrottling(false);
  });
  await inEditor('localStorage.setItem("openreel-onboarding-complete","true");localStorage.setItem("openreel-mograph-tour-complete","true");localStorage.setItem("openreel.language","en");true');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://openreel/")).webContents.reload());
  await clickControl("button","Create Horizontal project");
  await inEditor('window.__panelQaErrors=[];window.addEventListener("error", e => window.__panelQaErrors.push(String(e.message || e.target?.src)));window.addEventListener("unhandledrejection", e => window.__panelQaErrors.push(String(e.reason)));true');
  const input = '[data-tour="assets"] input[type="file"]';
  await expect.poll(() => inEditor("!!document.querySelector(" + JSON.stringify(input) + ")"), { timeout: 25_000 }).toBe(true);
  await app.evaluate(async ({ BrowserWindow }, { input, sample }) => {
    const contents = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://openreel/")).webContents;
    const debuggerApi = contents.debugger;
    debuggerApi.attach("1.3");
    try {
      const { root } = await debuggerApi.sendCommand("DOM.getDocument");
      const { nodeId } = await debuggerApi.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: input });
      await debuggerApi.sendCommand("DOM.setFileInputFiles", { nodeId, files: [sample] });
    } finally { debuggerApi.detach(); }
  }, { input, sample: path.join(desktop, "resources/samples/practice-cells.mp4") });
  await clickControl("button","Media actions for practice-cells.mp4");
  await clickControl('[role="menuitem"]',"Add to timeline");
  if (await inEditor('[...document.querySelectorAll("button")].some(el => el.textContent.trim() === "Match Video")')) {
    await clickControl("button","Match Video");
  }
  await clickControl('button,[role="button"]',"Select clip practice-cells",true);
  await expect.poll(() => inEditor(`!!document.querySelector('.workspace-inspector-tab-stack[data-clip-type="video"]')`)).toBe(true);
  if (await inEditor('Boolean(document.querySelector("button.workspace-compact-menu")?.getClientRects().length)')) {
    await clickControl("button", "Application menu");
  }
  await clickControl('[role="menuitem"]',"View");
  await clickControl('[role="menuitem"]',"AI assist",true);
  await expect.poll(() => inEditor('document.body.innerText.includes("Edit by chatting")'), { message: "Show the chat editor", timeout: 90_000 }).toBe(true);
  console.log("Desktop AI assistant and video clip Inspector loaded.");
} catch (error) {
  console.error("Recent renderer requests", await inEditor('performance.getEntriesByType("resource").slice(-14).map(r=>[r.name.split("/").pop(),Math.round(r.duration),r.responseStatus])').catch(String));
  console.error("Panel diagnostics", await inEditor('(async()=>{const all=performance.getEntriesByType("resource");const a=all.filter(r=>/ChatPanel|chat-ui|AgentChat/i.test(r.name));const modules=await Promise.all(a.slice(0,2).map(r=>Promise.race([import(r.name).then(m=>Object.keys(m)).catch(String),new Promise(resolve=>setTimeout(()=>resolve("import pending"),2000))])));return {errors:window.__panelQaErrors,chatAssets:a.map(r=>r.name),modules,visibility:document.visibilityState}})()').catch(String));
  console.error("Renderer", await inEditor("document.body.innerText.slice(0,3500)").catch(String));
  throw error;
} finally {
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); }).catch(() => {});
  await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}
