/**
 * Compare list_projects via desktop MCP using two OPENREEL_DESKTOP=1 Vite
 * output directories and the same apps/desktop/dist (pnpm exec tsup there).
 * node apps/web/scripts/bench-list-projects.mjs before after [projects] [KiB] [slots]
 * Each launch gets a private profile, endpoint and hidden window.
 */
/* global process, console, performance, window, IDBObjectStore, fetch, AbortSignal */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { desktopTarget, withDisposableDesktop } from "./disposable-desktop.mjs";
import { seedProjects } from "./recent-project-fixture.mjs";

const [before, after, count = "200", size = "256", versions = "3"] = process.argv.slice(2);
const [projects, sizeKiB, slots] = [count, size, versions].map(Number);
assert(before && after && [projects, sizeKiB, slots].every(Number.isSafeInteger));
assert(projects >= 0 && sizeKiB > 0 && slots > 0);
const targets = [before, after].map(dir => ({
  ...desktopTarget(dir), first: [], repeat: [], probes: [],
}));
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
  await withDisposableDesktop(target, async (page, endpoint) => {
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
  });
}
