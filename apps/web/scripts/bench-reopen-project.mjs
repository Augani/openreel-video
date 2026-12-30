/**
 * node apps/web/scripts/bench-reopen-project.mjs /tmp/before /tmp/after [videos] [--uhd] [--recovery] [--webkit|--firefox]
 * Compare production builds with the same FFmpeg test clip in disposable browser storage.
 * Defaults to installed Chrome. The other engines use the Playwright browser builds.
 */
/* global console, indexedDB, document, performance, window, localStorage, requestAnimationFrame, URL, File */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "@playwright/test";
import { preview } from "vite";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    recovery: { type: "boolean", default: false },
    uhd: { type: "boolean", default: false },
    webkit: { type: "boolean", default: false },
    firefox: { type: "boolean", default: false },
  },
});
const { recovery, uhd, webkit: useWebKit, firefox: useFirefox } = values;
assert(!(useFirefox && useWebKit), "Choose one browser per run");
assert(positionals.length === 2 || positionals.length === 3, "Expected two builds and an optional video count");
const dirs = positionals.slice(0, 2);
const resolution = uhd ? "3840x2160" : "640x360";
const defaultCount = useWebKit ? 4 : uhd ? 8 : 40;
const count = Number(positionals[2] ?? defaultCount);
assert(Number.isSafeInteger(count) && count > 0);
const shortRun = useWebKit || uhd;
const iterations = shortRun ? 6 : 8, warmups = shortRun ? 1 : 2;

function summary(samples) {
  const values = {};
  for (const key of ["timeline", "frame", "card", "posters", "all"]) {
    const times = samples.map(sample => sample[key]).sort((a, b) => a - b);
    if (!times.every(Number.isFinite)) {
      values[key] = null;
      continue;
    }
    const half = (times.length - 1) / 2;
    values[key] = {
      median: (times[Math.floor(half)] + times[Math.ceil(half)]) / 2,
      p90: times[Math.ceil(times.length * 0.9) - 1],
    };
  }
  return values;
}

const temp = mkdtempSync(join(tmpdir(), "openreel-reopen-"));
const file = join(temp, "reel.mp4");
const servers = [], targets = [], errors = [];
let browser;
try {
  execFileSync("ffmpeg", [
    "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", `testsrc2=size=${resolution}:rate=30:duration=2`,
    "-an", "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    "-g", "15", "-movflags", "+faststart", file,
  ]);
  const options = {
    locale: "en-US", viewport: { width: 1640, height: 1020 }, serviceWorkers: "block",
  };
  // WebKit needs persistent storage to put Files in IndexedDB. Use a
  // throwaway profile with a separate loopback origin for each build.
  const profile = useWebKit ? await webkit.launchPersistentContext(join(temp, "profile"), options) : null;
  if (profile) browser = profile.browser();
  else if (useFirefox) browser = await firefox.launch();
  else browser = await chromium.launch({ channel: "chrome" });
  const input = useWebKit ? { name: "reel.mp4", mimeType: "video/mp4", buffer: readFileSync(file) } : file;
  for (const dir of dirs) {
    const html = readFileSync(resolve(dir, "index.html"), "utf8");
    const entry = html.match(/data-openreel-entry[^>]*src="([^"]+)"/)?.[1];
    assert(entry, "Expected a production web build in " + dir);
    const server = await preview({
      configFile: false, envFile: false, logLevel: "error", build: { outDir: resolve(dir) },
      preview: { host: "127.0.0.1", port: 0 },
    });
    servers.push(server);
    const origin = server.resolvedUrls.local[0];
    const page = profile ? await profile.newPage() : await browser.newPage(options);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("openreel-onboarding-complete", "true");
      localStorage.setItem("openreel-mograph-tour-complete", "true");
    });
    await page.goto(origin);
    const fixture = await seed(page, input, count);
    targets.push({ dir, entry, page, origin, fixture, samples: [] });
  }
  for (let i = -warmups; i < iterations; i++) {
    for (const target of i % 2 ? [...targets].reverse() : targets) {
      const { page, origin, fixture } = target;
      await page.bringToFront();
      await page.goto(origin, { waitUntil: "networkidle" });
      assert.equal(await page.locator("script[data-openreel-entry]").getAttribute("src"), target.entry);
      const trial = await measure(page, fixture, count, recovery);
      if (i >= 0) target.samples.push(trial);
    }
  }
  assert.deepEqual(errors, []);
  // Auto preview can use a smaller canvas for UHD. Reject a comparison
  // across different preview resolutions, including changes between runs.
  const size = uhd ? targets[0].samples[0].size : [640, 360];
  for (const { samples } of targets) {
    for (const sample of samples) assert.deepEqual(sample.size, size);
  }
  const results = targets.map(({ dir, entry, samples }) => ({ dir, entry, ms: summary(samples), samples }));
  console.log(JSON.stringify({
    browser: browser.browserType().name(), engine: browser.version(), resolution,
    count, recovery, warmups, iterations, results,
  }, null, 2));
} finally {
  try {
    if (browser) await Promise.all(browser.contexts().map(context => context.close()));
  } finally {
    await Promise.all([browser?.close(), ...servers.map(server => server.close())]);
    rmSync(temp, { recursive: true, force: true });
  }
}

async function seed(page, file, count) {
  // Use the editor's real import, timeline and save formats. Only the media
  // bin is enlarged, with a distinct file and media ID for each extra take.
  await page.getByRole("button", { name: "Create Horizontal project" }).click();
  await page.locator('canvas[aria-label^="Program frame"]').first().waitFor();
  await page.locator('[data-tour="assets"] input[type="file"]').setInputFiles(file);
  await page.getByRole("button", { name: "Media actions for reel.mp4" }).click();
  await page.getByRole("menuitem", { name: "Add to timeline", exact: true }).click();
  await page.getByRole("button", { name: "Match Video" }).click();
  const clip = await page.locator("[data-timeline-item-id]").first().getAttribute("data-timeline-item-id");
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("m");
  const marker = await page.getByTestId("ruler-marker").first().getAttribute("data-marker-id");
  assert(clip && marker);
  await page.getByRole("button", { name: "Project menu", exact: true }).press("Enter");
  const menu = page.getByRole("dialog", { name: "Project menu" });
  await menu.getByRole("button", { name: "New Project", exact: true }).click();
  await menu.waitFor({ state: "detached" });

  // Let the editor flush the blank replacement on pagehide, then put the
  // fixture first in the recovery dialog, just as the last saved edit would be.
  await page.reload({ waitUntil: "networkidle" });
  const name = await page.evaluate(async ({ marker, count }) => {
    const read = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const write = (db, store, records) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      for (const record of records) tx.objectStore(store).put(record);
    });
    const saves = await read(indexedDB.open("openreel-autosave"));
    const media = await read(indexedDB.open("openreel-db"));
    try {
      const records = await read(saves.transaction("autosaves").objectStore("autosaves").getAll());
      const save = records.find(row => row.data.includes(marker));
      const project = JSON.parse(save.data);
      const [item] = project.mediaLibrary.items;
      if (item.type !== "video" || item.thumbnailUrl) throw new Error("Expected a video without a saved poster");
      const source = await read(media.transaction("media").objectStore("media").get(item.id));
      const copies = [];
      for (let i = 1; i < count; ++i) {
        const id = item.id + "-" + i, name = "take-" + i + ".mp4";
        const blob = new File([source.blob], name, { type: source.blob.type });
        copies.push({ ...source, id, blob });
        project.mediaLibrary.items.push({ ...item, id, name, sourceFile: { ...item.sourceFile, name } });
      }
      await write(media, "media", copies);
      await write(saves, "autosaves", [{ ...save, timestamp: Date.now(), data: JSON.stringify(project) }]);
      return project.name;
    } finally {
      media.close();
      saves.close();
    }
  }, { marker, count });
  return { clip, marker, name };
}

async function measure(page, fixture, count, recovery) {
  if (!recovery) {
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("button", { name: "Recent projects", exact: true }).press("Enter");
  }
  const action = page.getByRole("button", {
    name: recovery ? "Recover Project" : "Open " + fixture.name, exact: true,
  });
  await action.evaluate((button, { clip, marker, count, useWebKit }) => {
    window.reopen = {};
    button.addEventListener("click", () => {
      const start = performance.now();
      const elapsed = () => performance.now() - start;
      const state = window.reopen;
      // Check how long the background work takes too. Each recovery poster
      // for this fixture creates one JPEG URL. The next navigation resets it.
      const create = URL.createObjectURL;
      let posters = 0;
      URL.createObjectURL = function(blob) {
        const url = create.call(this, blob);
        if (blob.type === "image/jpeg" && ++posters === count) state.posters = elapsed();
        return url;
      };
      const check = () => {
        if (!state.timeline && document.querySelector('[data-marker-id="' + marker + '"]') &&
            document.querySelector('[data-timeline-item-id="' + clip + '"]')) {
          state.timeline = elapsed();
        }
        if (state.timeline && !state.paint) {
          const canvas = document.querySelector('canvas[aria-label^="Program frame"][aria-busy="false"]');
          if (canvas) {
            // A mounted canvas can still show the blank project. Require a
            // nonblank test pattern and allow one paint before recording.
            const copy = document.createElement("canvas");
            copy.width = 32;
            copy.height = 18;
            const ctx = copy.getContext("2d");
            ctx.drawImage(canvas, 0, 0, 32, 18);
            const pixels = ctx.getImageData(0, 0, 32, 18).data;
            let colored = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              const [r, g, b] = pixels.subarray(i, i + 3);
              if (Math.max(r, g, b) - Math.min(r, g, b) > 100) colored++;
            }
            if (colored > 60) {
              state.size = [canvas.width, canvas.height];
              state.paint = elapsed();
              requestAnimationFrame(() => { state.frame = elapsed(); });
            }
          }
        }
        if (state.timeline && !state.card) {
          const card = document.querySelector('[aria-label^="Select media "] img');
          if (card?.naturalWidth) state.card = elapsed();
        }
        // The grid is virtualized. Wait for all JPEGs and every mounted tile.
        if (state.frame && state.posters && state.card) {
          const cards = [...document.querySelectorAll('[aria-label^="Select media "]')];
          if (cards.length && cards.every(tile => tile.querySelector("img")?.naturalWidth)) {
            state.all = elapsed();
            return;
          }
        }
        // Before the fix WebKit could time out every poster, then open
        // the timeline. Keep that frame sample and flag missing thumbnails.
        if (useWebKit && !posters && state.frame && elapsed() - state.frame >= 2000) {
          state.missingPosters = count;
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    }, { capture: true, once: true });
  }, { ...fixture, count, useWebKit });
  await action.press("Enter");
  await page.waitForFunction(() => window.reopen.all || window.reopen.missingPosters, undefined, { timeout: 30_000 });
  return page.evaluate(() => window.reopen);
}
