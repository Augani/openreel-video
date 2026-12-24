// Drive the packaged renderer through its Electron WebContents, including on Windows hosted runners.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const desktop = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const requireDesktop = createRequire(new URL("../package.json", import.meta.url));
const { _electron, expect } = createRequire(new URL("../../web/package.json", import.meta.url))("@playwright/test");
const profile = await mkdtemp(path.join(tmpdir(), "openreel-panel-smoke-"));
const endpointFile = path.join(profile, "review-mcp.json");
const packaged = process.env.OPENREEL_SMOKE_EXECUTABLE;
const app = await _electron.launch({
  executablePath: packaged || requireDesktop("electron"),
  cwd: desktop,
  args: [...(packaged ? [] : [desktop]), "--user-data-dir=" + profile],
  env: { ...process.env, OPENREEL_SKIP_ONBOARDING: "1", OPENREEL_MCP_ENDPOINT_FILE: endpointFile },
  timeout: 90_000,
});

async function inEditor(expression) {
  return app.evaluate(({ BrowserWindow }, js) => {
    const contents = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://openreel/"))?.webContents;
    return contents ? contents.executeJavaScript(js, true) : null;
  }, expression);
}

// Exercise the installed bridge from outside Electron. Use only this profile's
// loopback endpoint, the shipped practice clip and the disposable project.
async function verifyMcpEditing() {
  const endpoint = JSON.parse(await readFile(endpointFile, "utf8"));
  const server = new URL(endpoint.url);
  if (server.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(server.hostname)) {
    throw new Error("Expected local MCP transport");
  }
  let id = 0;
  async function rpc(method, params = {}) {
    const response = await fetch(server, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + endpoint.token },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(45000),
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    if (data.error || data.result?.isError) throw new Error("Packaged MCP failed " + (params.name ?? method));
    return data.result;
  }
  async function call(name, args = {}) {
    return (await rpc("tools/call", { name, arguments: args })).structuredContent;
  }
  const { tools } = await rpc("tools/list");
  for (const name of ["inspect_frames", "get_render_status", "create_custom_effect", "add_media_overlay"]) {
    expect(tools.some((tool) => tool.name === name)).toBe(true);
  }
  const listed = await call("list_clips");
  const clips = listed.result ?? listed.clips ?? listed;
  const clip = clips.find((item) => item.trackType === "video");
  expect(clip.durationSec).toBeGreaterThan(5.5);
  const times = [0.5, 3, 5.5];
  const frames = await rpc("tools/call", { name: "inspect_frames", arguments: { times, maxSize: 256 } });
  const sheet = frames.content.find((item) => item.type === "image");
  expect(sheet.data.length).toBeGreaterThan(100);
  expect(frames.structuredContent.samples).toHaveLength(3);
  const source = await call("inspect_frames", { mediaId: clip.mediaId, frames: [125, 0], maxSize: 192, includeImage: false });
  expect(source.samples).toHaveLength(2);
  const effect = await call("create_custom_effect", {
    clipId: clip.id, name: "Review exposure", steps: [{ type: "brightness", params: { value: 0.25 } }],
  });
  expect(effect.effectIds).toHaveLength(1);
  const compare = await call("inspect_frames", { times: [0.5, 3], compareEffects: true, maxSize: 256, includeImage: false });
  const luma = compare.samples.map((sample) => sample.meanLuma);
  expect(luma).toHaveLength(4);
  expect(luma[1] > luma[0] || luma[3] > luma[2]).toBe(true);
  const overlay = await call("add_media_overlay", { mediaId: clip.mediaId, startTime: 2, duration: 2, position: "top-right", scale: 0.36 });
  expect(overlay.clipId).toBeTruthy();
  const after = await call("inspect_frames", { times, maxSize: 192, includeImage: false });
  const layers = after.samples.map((s) => s.clipIds.length);
  expect(layers).toEqual([1, 2, 1]);
  const range = { fromSec: 0, toSec: 5.9, limit: 1 };
  const page = await call("get_render_status", range);
  expect(page.total).toBe(3);
  expect(page.nextOffset).toBe(1);
  const next = await call("get_render_status", { ...range, offset: page.nextOffset });
  expect(next.segments[0].reasons).toContain("multi-layer composite");
  console.log("Verified installed MCP edit", JSON.stringify({ tools: tools.length, sheetBytes: Buffer.from(sheet.data, "base64").length, luma, layers, segments: page.total }));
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
  // Exercise the built main process, including the JSON files resolved from
  // the installed app's archive. A source-only test misses packaging errors.
  for (const locale of ["cs", "fr", "tr", "vi", "zh-CN", "en"]) {
    const expected = locale === "en" ? "File" : JSON.parse(
      await readFile(path.join(desktop, "../../packages/i18n/src", locale + ".json"), "utf8"),
    ).File;
    const selection = JSON.stringify({ preference: locale, locale });
    await inEditor(`window.openreel.language.set(${selection})`);
    const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map(item => item.label));
    expect(menu).toContain(expected);
  }
  console.log("All six desktop menu languages loaded.");
  if (process.env.OPENREEL_VERIFY_EDIT === "1") await verifyMcpEditing();
} catch (error) {
  console.error("Recent renderer requests", await inEditor('performance.getEntriesByType("resource").slice(-14).map(r=>[r.name.split("/").pop(),Math.round(r.duration),r.responseStatus])').catch(String));
  console.error("Renderer", await inEditor("document.body.innerText.slice(0,3500)").catch(String));
  throw error;
} finally {
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); }).catch(() => {});
  await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}
