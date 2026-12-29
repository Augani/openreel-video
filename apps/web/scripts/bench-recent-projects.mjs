/**
 * From the repository root, supply two production web builds, baseline first.
 * node apps/web/scripts/bench-recent-projects.mjs /tmp/before /tmp/after [projects] [--menu]
 * Add --menu to time the first open and a refresh of the editor's Project menu.
 * Uses separate temporary Chrome contexts. Two warm-ups, twelve alternating pairs.
 */
/* global process, console, localStorage, indexedDB, performance, MutationObserver, document, requestAnimationFrame, window */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { preview } from "vite";

const dirs = process.argv.slice(2, 4);
const menu = process.argv.includes("--menu");
const projects = Number(process.argv.slice(4).find(arg => arg !== "--menu") ?? 200);
assert(dirs.length === 2 && Number.isSafeInteger(projects) && projects >= 0);
if (menu) assert(projects > 0, "The menu benchmark needs a saved project");
const count = projects * 3;
const warmups = 2, iterations = 12;
const entries = dirs.map(dir => {
  const html = readFileSync(resolve(dir, "index.html"), "utf8");
  const entry = html.match(/data-openreel-entry[^>]*src="([^"]+)"/)?.[1];
  assert(entry, "Expected a production web build in " + dir);
  return entry;
});
const browser = await chromium.launch({ channel: "chrome" });
const servers = [], errors = [];
try {
  const targets = [];
  for (const [index, dir] of dirs.entries()) {
    const server = await preview({
      configFile: false, envFile: false, logLevel: "error", build: { outDir: resolve(dir) },
      preview: { host: "127.0.0.1", port: 0 },
    });
    servers.push(server);
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({
      locale: "en-US", viewport: { width: 1640, height: 1020 }, serviceWorkers: "block",
    });
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(origin + "manifest.json");
    await seed(page, count);
    targets.push({ dir, entry: entries[index], origin, page, first: [], revisit: [] });
  }
  for (let i = -warmups; i < iterations; i++) {
    for (const target of i % 2 ? [...targets].reverse() : targets) {
      const { page, origin } = target;
      await page.bringToFront();
      await page.goto(origin, { waitUntil: "networkidle" });
      assert.equal(await page.locator("script[data-openreel-entry]").getAttribute("src"), target.entry);
      if (count) await page.getByRole("button", { name: "Close dialog" }).click();
      if (menu) await enterEditor(page);
      for (const visit of ["first", "revisit"]) {
        const ms = menu ? await openMenu(page, count, `${i}-${visit}`) : await openRecent(page, count);
        if (i >= 0) target[visit].push(ms);
        if (!menu) await page.getByRole("button", { name: "Back", exact: true }).click();
      }
    }
  }
  assert.deepEqual(errors, []);
  const results = targets.map(({ dir, entry, first, revisit }) => ({
    dir, entry, first: stats(first), revisit: stats(revisit),
  }));
  console.log(JSON.stringify({ chrome: browser.version(), menu, projects, warmups, iterations, results }, null, 2));
} finally {
  // Close temporary contexts explicitly to flush their IndexedDB handles.
  // Release both preview ports independently of Chrome's shutdown.
  try {
    await Promise.all(browser.contexts().map(context => context.close()));
  } finally {
    await Promise.all([browser.close(), ...servers.map(server => server.close())]);
  }
}

function stats(samples) {
  const ms = [...samples].sort((a, b) => a - b);
  const middle = (ms.length - 1) / 2;
  const round = n => Math.round(n * 10) / 10;
  return {
    medianMs: round((ms[Math.floor(middle)] + ms[Math.ceil(middle)]) / 2),
    p90Ms: round(ms[Math.ceil(ms.length * 0.9) - 1]),
    samplesMs: samples.map(round),
  };
}

async function seed(page, count) {
  await page.evaluate(async (count) => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("openreel-autosave", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("autosaves", { keyPath: "id" });
        for (const key of ["projectId", "timestamp", "slot"]) store.createIndex(key, key);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // Synthetic snapshots only. Recent projects reads the envelope and never
    // needs to decode media or restore this timeline to show the project name.
    const clips = Array.from({ length: 1200 }, (_, i) => ({
      id: "clip-" + i, source: "media-" + (i % 17), startTime: i * 5, duration: 5,
      transform: { x: i % 100, y: 10, rotation: 0, scale: 1 }, effects: [],
    }));
    const data = JSON.stringify({ timeline: { tracks: [{ clips }] } }).padEnd(256 * 1024, " ");
    if (data.length !== 256 * 1024) throw new Error("Unexpected snapshot size");
    for (let start = 0; start < count; start += 20) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("autosaves", "readwrite");
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        for (let i = start; i < Math.min(start + 20, count); ++i) {
          const projectId = "project-" + Math.floor(i / 3), slot = i % 3;
          tx.objectStore("autosaves").put({
            id: projectId + "-slot-" + slot, projectId, projectName: "Edit " + i,
            slot, timestamp: 1796418000000 + i, data,
          });
        }
      });
    }
    db.close();
  }, count);
}

async function enterEditor(page) {
  await page.getByRole("button", { name: "Create Horizontal project" }).click();
  await page.locator("[data-timeline-ruler]").first().waitFor();
  await page.waitForLoadState("networkidle");
}

async function openMenu(page, count, iteration) {
  // Every activation must show fresh data. Otherwise the old menu can
  // briefly show stale buttons from the previous activation and finish early.
  const name = `Edit ${count - 1} (${iteration})`;
  await page.evaluate(({ name, count }) => new Promise((resolve, reject) => {
    const request = indexedDB.open("openreel-autosave");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("autosaves", "readwrite");
      const store = tx.objectStore("autosaves");
      const read = store.get("project-" + (count / 3 - 1) + "-slot-2");
      read.onsuccess = () => store.put({ ...read.result, projectName: name });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  }), { name, count });
  const ms = await openRecent(page, count, name);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Project menu" }).waitFor({ state: "detached" });
  return ms;
}

async function openRecent(page, count, updatedName) {
  const recent = page.getByRole("button", { name: updatedName ? "Project menu" : "Recent projects", exact: true });
  const expected = Array.from({ length: Math.min(count / 3, 10) }, (_, i) => "Open Edit " + (count - 1 - 3 * i));
  if (updatedName) expected[0] = "Open " + updatedName;
  await recent.evaluate((button, labels) => {
    button.addEventListener("click", () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        const buttons = document.querySelectorAll('button[aria-label^="Open Edit "]');
        const ready = labels.length
          ? labels.every((label, i) => buttons[i]?.getAttribute("aria-label") === label)
          : document.body.textContent.includes("No Recent Projects");
        if (!ready) return;
        observer.disconnect();
        // Include one paint opportunity after all requested cards have mounted.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.recentMs = performance.now() - start;
        }));
      });
      observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["aria-label"] });
    }, { capture: true, once: true });
    window.recentMs = null;
  }, expected);
  await recent.press("Enter");
  await page.waitForFunction(() => window.recentMs != null, undefined, { timeout: 15000 });
  const names = await page.locator('button[aria-label^="Open Edit "]').evaluateAll(
    (buttons) => buttons.map(b => b.getAttribute("aria-label")),
  );
  assert.deepEqual(updatedName ? names.slice(0, expected.length) : names, expected);
  return page.evaluate(() => window.recentMs);
}
