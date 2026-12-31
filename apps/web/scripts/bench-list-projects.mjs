/**
 * Compare list_projects via desktop MCP using two OPENREEL_DESKTOP=1 Vite
 * output directories and the same apps/desktop/dist (pnpm exec tsup there).
 * node apps/web/scripts/bench-list-projects.mjs before after [projects] [KiB] [slots]
 * Each launch gets a private profile, endpoint and hidden window.
 */
/* global process, console, performance, window, document, location, IDBObjectStore, fetch, AbortSignal */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { _electron as electron } from "@playwright/test";
import { seedProjects } from "./recent-project-fixture.mjs";

const [before, after, count = "200", size = "256", versions = "3"] = process.argv.slice(2);
const [projects, sizeKiB, slots] = [count, size, versions].map(Number);
assert(before && after && [projects, sizeKiB, slots].every(Number.isSafeInteger));
assert(projects >= 0 && sizeKiB > 0 && slots > 0);
const executablePath = createRequire(new URL("../../desktop/package.json", import.meta.url))("electron");
const targets = [before, after].map(dir => {
  const html = readFileSync(resolve(dir, "index.html"), "utf8");
  const entry = html.match(/<script [^>]*src="([^"]*\/assets\/index-[^"]+\.js)"/)?.[1];
  assert(entry, "Expected a production desktop renderer in " + dir);
  return { dir, entry, first: [], repeat: [], probes: [] };
});
const expected = Array.from({ length: projects }, (_, i) => {
  const project = projects - i - 1, index = (project + 1) * slots - 1;
  return { id: `project-${project}-slot-${slots - 1}`, name: "Edit " + index, modifiedAt: 1796418000000 + index };
});

for (let i = 0; i < 4; ++i) {
  for (const target of i % 2 ? [...targets].reverse() : targets) await measure(target);
}
console.log(JSON.stringify({ projects, sizeKiB, slots, targets: targets.map(t => ({
  dir: t.dir, entry: t.entry, electron: t.electron, first: stats(t.first), repeat: stats(t.repeat), probes: t.probes,
})) }, null, 2));

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b), mid = sorted.length / 2;
  const medianMs = +((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2);
  return { medianMs, p90Ms: sorted[Math.ceil(sorted.length * 0.9) - 1], samples };
}

async function measure(target) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "openreel-list-")));
  const profile = join(work, "profile"), endpoint = join(profile, "mcp.json");
  let app;
  try {
    mkdirSync(profile);
    mkdirSync(join(work, "web"));
    cpSync(new URL("../../desktop/dist", import.meta.url), join(work, "desktop/dist"), { recursive: true });
    symlinkSync(resolve(target.dir), join(work, "web/dist"), "junction");
    // Only this disposable main process sees the window and directory overrides.
    writeFileSync(join(work, "start.cjs"), `
      const { app } = require("electron");
      if (process.platform === "darwin") app.setActivationPolicy("prohibited");
      for (const key of ["home", "appData", "userData", "sessionData", "documents", "downloads",
                         "music", "videos", "pictures", "logs", "crashDumps", "temp"]) app.setPath(key, process.env.HOME);
      app.on("browser-window-created", (_, win) => {
        win.show = win.showInactive = win.focus = () => {};
        win.webContents.setBackgroundThrottling(false);
      });
      require("./desktop/dist/main/index.js");
    `);
    app = await electron.launch({
      executablePath, cwd: work,
      args: [join(work, "start.cjs"), "--user-data-dir=" + profile, "--disable-background-networking", "--enable-precise-memory-info"],
      env: {
        HOME: profile, CFFIXED_USER_HOME: profile, TMPDIR: profile, PATH: process.env.PATH,
        DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        SystemRoot: process.env.SystemRoot, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
        LANG: "en_US.UTF-8", OPENREEL_PERF: "1", OPENREEL_MCP_ENDPOINT_FILE: endpoint,
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => location.protocol === "app:" && document.querySelector("#root")?.children.length);
    assert.equal(await page.evaluate(() => window.openreel?.platform), "desktop");
    assert(await page.evaluate(src => [...document.scripts].some(s => s.getAttribute("src") === src), target.entry));
    target.electron = await app.evaluate(() => process.versions.electron);
    await page.context().setOffline(true);
    assert(await app.evaluate(({ app, BrowserWindow }, dir) =>
      app.getPath("userData") === dir && app.getPath("sessionData") === dir &&
      BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused()), profile));
    await seedProjects(page, projects * slots, slots, sizeKiB);
    for (let i = 0; i < 200 && !existsSync(endpoint); ++i) await delay(25);
    const { url, port, token } = JSON.parse(readFileSync(endpoint, "utf8"));
    assert(Number.isInteger(port) && url === `http://127.0.0.1:${port}/mcp` && token);

    async function list(id) {
      const start = performance.now();
      const response = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "list_projects", arguments: {} } }),
      });
      const { result } = await response.json();
      assert(response.ok && result && !result.isError);
      const text = result.content[0].text;
      const rows = JSON.parse(text.slice(text.indexOf("\n\n") + 2)).projects;
      const ms = performance.now() - start;
      assert.deepEqual(rows, expected);
      return +ms.toFixed(2);
    }
    target.first.push(await list(1));
    await list(2);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
    const cpuMs = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      return 1000 * metrics.find(m => m.name === "TaskDuration").value;
    };
    const startCpu = await cpuMs();
    for (let i = 3; i <= 10; ++i) target.repeat.push(await list(i));
    const cpuMsPerCall = (await cpuMs() - startCpu) / 8;

    // Sample JS heap at successful reads on a final, untimed request.
    // The instrumented renderer exits immediately afterward.
    await cdp.send("HeapProfiler.collectGarbage");
    await page.evaluate(() => {
      const start = performance.memory.usedJSHeapSize;
      const probe = window.probe = { values: 0, heapBytes: 0 };
      for (const method of ["get", "getAll"]) {
        const original = IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method] = function (...args) {
          const req = original.apply(this, args);
          if (this.name === "autosaves") req.addEventListener("success", () => {
            probe.values += method === "getAll" ? req.result.length : Number(!!req.result);
            probe.heapBytes = Math.max(probe.heapBytes, performance.memory.usedJSHeapSize - start);
          });
          return req;
        };
      }
    });
    await list(11);
    target.probes.push({ cpuMsPerCall, ...(await page.evaluate(() => window.probe)) });
  } finally {
    if (app) {
      const closed = app.waitForEvent("close");
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await closed;
    }
    rmSync(work, { recursive: true, maxRetries: 3 });
  }
}
