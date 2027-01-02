/**
 * node apps/web/scripts/bench-reopen-project.mjs /tmp/before /tmp/after [videos] [--uhd|--anamorphic] [--recovery] [--webkit|--firefox|--desktop]
 * Compare production builds with the same FFmpeg test clip in disposable browser storage.
 * Defaults to installed Chrome. The other web engines use the Playwright browser builds.
 * --desktop needs two OPENREEL_DESKTOP=1 builds and apps/desktop/dist (pnpm exec tsup there).
 */
/* global console, indexedDB, document, performance, window, localStorage, requestAnimationFrame, URL, File */
/* global CanvasRenderingContext2D, HTMLCanvasElement, Image, crypto */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "@playwright/test";
import { preview } from "vite";
import { desktopTarget, withDisposableDesktop } from "./disposable-desktop.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    desktop: { type: "boolean", default: false },
    recovery: { type: "boolean", default: false },
    uhd: { type: "boolean", default: false },
    anamorphic: { type: "boolean", default: false },
    webkit: { type: "boolean", default: false },
    firefox: { type: "boolean", default: false },
  },
});
const { desktop, recovery, uhd, anamorphic, webkit: useWebKit, firefox: useFirefox } = values;
assert(!(uhd && anamorphic), "Choose one fixture per run");
assert([desktop, useFirefox, useWebKit].filter(Boolean).length <= 1, "Choose one engine per run");
assert(positionals.length === 2 || positionals.length === 3, "Expected two builds and an optional video count");
const dirs = positionals.slice(0, 2);
const resolution = anamorphic ? "640x480" : uhd ? "3840x2160" : "640x360";
const defaultCount = useWebKit ? 4 : uhd ? 8 : anamorphic ? 24 : 40;
const count = Number(positionals[2] ?? defaultCount);
assert(Number.isSafeInteger(count) && count > 0);
const shortRun = useWebKit || uhd;
const iterations = desktop ? 12 : shortRun ? 6 : 8, warmups = desktop ? 2 : shortRun ? 1 : 2;

function summary(samples, keys) {
  const values = {};
  for (const key of keys) {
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
  if (desktop) await runDesktop();
  else await runWeb();
  assert.deepEqual(errors, []);
  // Auto preview can use a smaller canvas for UHD. Reject a comparison
  // across different preview resolutions, including changes between runs.
  const size = uhd ? targets[0].samples[0].size : resolution.split("x").map(Number);
  for (const { samples } of targets) {
    for (const sample of samples) {
      assert.deepEqual(sample.size, size);
      if (sample.missingPosters) assert(useWebKit && samples === targets[0].samples, "Missing posters");
      else if (!anamorphic) {
        assert.equal(sample.posterHash, targets[1].samples[0].posterHash);
      }
      if (anamorphic) {
        // Older WebKit builds could return a black first JPEG. Compare the
        // other nine independently and require the second build to fix it.
        const reference = targets[1].samples[0];
        assert.equal(sample.tailHash, reference.tailHash);
        if (sample.blankPoster) assert(useWebKit && samples === targets[0].samples, "Blank poster");
        else assert.equal(sample.posterHash, reference.posterHash);
      }
    }
  }
  const times = ["timeline", "frame", "card", "posters", "all"];
  if (anamorphic) times.push("displayCard", "lastStrip");
  if (targets[0].samples[0].cpu !== undefined) times.push("cpu");
  const results = targets.map(({ dir, entry, samples }) => ({
    dir, entry, ms: summary(samples, times),
    counts: anamorphic ? summary(samples, ["strips", "peak", "interim"]) : undefined, samples,
  }));
  console.log(JSON.stringify({
    browser: desktop ? "electron" : browser.browserType().name(),
    engine: desktop ? targets[0].electron : browser.version(), resolution,
    count, recovery, anamorphic, warmups, iterations, results,
  }, null, 2));
} finally {
  try {
    if (browser) await Promise.all(browser.contexts().map(context => context.close()));
  } finally {
    await Promise.all([browser?.close(), ...servers.map(server => server.close())]);
    rmSync(temp, { recursive: true, force: true });
  }
}

function skipTours() {
  localStorage.setItem("openreel-onboarding-complete", "true");
  localStorage.setItem("openreel-mograph-tour-complete", "true");
}

async function runWeb() {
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
    await page.addInitScript(skipTours);
    await page.goto(origin);
    const fixture = await seed(page, input, count);
    targets.push({ dir, entry, page, origin, fixture, samples: [] });
  }
  for (let i = -warmups; i < iterations; i++) {
    for (const target of i % 2 ? [...targets].reverse() : targets) {
      await target.page.bringToFront();
      await trial(target, target.page, target.origin, target.fixture, i);
    }
  }
}

async function runDesktop() {
  const origin = "app://openreel/";
  for (const dir of dirs) targets.push({ ...desktopTarget(dir), samples: [] });
  // Keep only one Electron app resident. Reverse the build order in a
  // second pair of fresh profiles, with one warm-up in each profile.
  for (const target of [...targets, ...targets.slice().reverse()]) {
    await withDisposableDesktop(target, async page => {
      page.on("pageerror", error => errors.push(error.message));
      await page.evaluate(skipTours);
      await page.goto(origin + "index.html", { waitUntil: "networkidle" });
      const fixture = await seed(page, file, count);
      for (let i = -warmups / 2; i < iterations / 2; i++) {
        await trial(target, page, origin, fixture, i);
      }
    });
  }
}

async function trial(target, page, origin, fixture, i) {
  if (anamorphic) await restoreSnapshot(page, origin, fixture.snapshot);
  await page.goto(desktop ? origin + "index.html" : origin, { waitUntil: "networkidle" });
  assert(await page.evaluate(src => [...document.scripts].some(s => s.getAttribute("src") === src), target.entry));
  const sample = await measure(page, fixture, count, recovery);
  if (i >= 0) target.samples.push(sample);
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
  const fixture = await page.evaluate(async ({ marker, count, anamorphic }) => {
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
      if (anamorphic) item.interpretation = { pixelAspectRatio: 4 / 3 };
      const copies = [];
      for (let i = 1; i < count; ++i) {
        const id = item.id + "-" + i, name = "take-" + i + ".mp4";
        const blob = new File([source.blob], name, { type: source.blob.type });
        copies.push({ ...source, id, blob });
        project.mediaLibrary.items.push({ ...item, id, name, sourceFile: { ...item.sourceFile, name } });
      }
      await write(media, "media", copies);
      const snapshot = { ...save, timestamp: Date.now(), data: JSON.stringify(project) };
      await write(saves, "autosaves", [snapshot]);
      return { name: project.name, snapshot: anamorphic ? snapshot : undefined };
    } finally {
      media.close();
      saves.close();
    }
  }, { marker, count, anamorphic });
  return { clip, marker, ...fixture };
}

// Corrected posters are persisted. Between trials unload the editor, then
// put the original snapshot back in this build's disposable profile.
async function restoreSnapshot(page, origin, snapshot) {
  await page.goto(origin + "manifest.json");
  await page.evaluate(save => new Promise((resolve, reject) => {
    const open = indexedDB.open("openreel-autosave");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("autosaves", "readwrite");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.objectStore("autosaves").put({ ...save, timestamp: Date.now() });
    };
  }), snapshot);
}

async function measure(page, fixture, count, recovery) {
  if (!recovery) {
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("button", { name: "Recent projects", exact: true }).press("Enter");
  }
  const action = page.getByRole("button", {
    name: recovery ? "Recover Project" : "Open " + fixture.name, exact: true,
  });
  await action.evaluate((button, { clip, marker, count, useWebKit, anamorphic }) => {
    window.reopen = {};
    button.addEventListener("click", () => {
      const start = performance.now();
      const elapsed = () => performance.now() - start;
      const state = window.reopen;
      const hasPattern = source => {
        const copy = document.createElement("canvas");
        copy.width = 32;
        copy.height = 18;
        const ctx = copy.getContext("2d");
        ctx.drawImage(source, 0, 0, 32, 18);
        const pixels = ctx.getImageData(0, 0, 32, 18).data;
        let colored = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const [r, g, b] = pixels.subarray(i, i + 3);
          if (Math.max(r, g, b) - Math.min(r, g, b) > 100) colored++;
        }
        return colored > 60;
      };
      // Single posters create a JPEG blob URL. Filmstrips encode JPEG
      // data URLs directly. The next navigation resets both probes.
      const create = URL.createObjectURL;
      let posters = 0, active = 0;
      const sources = new Map(), jpegs = [];
      URL.createObjectURL = function(blob) {
        const url = create.call(this, blob);
        if (anamorphic && blob.type?.startsWith("video/")) sources.set(url, blob);
        if (blob.type === "image/jpeg") {
          if (!anamorphic) jpegs.push(blob);
          if (++posters === count && !anamorphic) state.posters = elapsed();
        }
        return url;
      };
      if (!anamorphic) {
        // Each take has identical bytes. Check every JPEG after timing
        // so a blank or different frame cannot look like a faster poster.
        window.inspectPosters = async () => {
          const hashes = new Set();
          for (const blob of jpegs) {
            const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
            hashes.add(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""));
          }
          const image = document.querySelector('[aria-label^="Select media "] img');
          return { hashes: [...hashes], total: jpegs.length, colored: hasPattern(image) };
        };
      } else {
        // Count one 10-frame strip per distinct file. Also record repeated
        // strips and how many overlap between their first and last JPEG.
        window.inspectStrip = async () => {
          const strip = window.sampleStrip;
          const image = new Image();
          image.src = strip[0];
          await image.decode();
          return { strip, blankPoster: !hasPattern(image) };
        };
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        const encode = HTMLCanvasElement.prototype.toDataURL;
        const strips = new WeakMap(), complete = new Set();
        state.peak = state.strips = 0;
        CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
          const canvas = this.canvas;
          if (canvas.width === 160 && canvas.height === 90 && !strips.has(canvas) && sources.has(image.src)) {
            strips.set(canvas, { source: sources.get(image.src), frames: [] });
          }
          return draw.call(this, image, ...args);
        };
        HTMLCanvasElement.prototype.toDataURL = function(...args) {
          const url = encode.apply(this, args);
          const strip = strips.get(this);
          if (strip && args[0] === "image/jpeg") {
            if (!strip.frames.length) state.peak = Math.max(state.peak, ++active);
            if (strip.frames.push(url) === 10) {
              active--;
              state.strips++;
              window.sampleStrip ??= strip.frames;
              complete.add(strip.source);
              state.lastStrip = elapsed();
              if (complete.size === count) state.posters ??= state.lastStrip;
            }
          }
          return url;
        };
      }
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
            if (hasPattern(canvas)) {
              state.size = [canvas.width, canvas.height];
              state.paint = elapsed();
              requestAnimationFrame(() => { state.frame = elapsed(); });
            }
          }
        }
        if (state.timeline && (!state.card || (anamorphic && !state.displayCard))) {
          const card = document.querySelector('[aria-label^="Select media "] img');
          if (card?.naturalWidth) state.card ??= elapsed();
          if (anamorphic && card?.naturalWidth === 160 && card.naturalHeight === 90) state.displayCard = elapsed();
        }
        // The grid is virtualized. Wait for all JPEGs and every mounted tile.
        if (state.frame && state.posters && state.card && !state.all) {
          const cards = [...document.querySelectorAll('[aria-label^="Select media "]')];
          if (cards.length && cards.every(tile => {
            const img = tile.querySelector("img");
            return anamorphic ? img?.naturalWidth === 160 && img.naturalHeight === 90 : img?.naturalWidth;
          })) {
            state.all = elapsed();
          }
        }
        // Additional decoders can start after every card already looks
        // correct. Exclude this quiet window from the recorded wall times.
        if (state.all && (!anamorphic || (!active && elapsed() - state.lastStrip > 250))) {
          if (anamorphic) state.interim = posters;
          window.reopenDone = true;
          return;
        }
        // Before the fix WebKit could time out every poster, then open
        // the timeline. Keep that frame sample and flag missing thumbnails.
        if (useWebKit && !anamorphic && !posters && state.frame && elapsed() - state.frame >= 2000) {
          state.missingPosters = count;
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    }, { capture: true, once: true });
  }, { clip: fixture.clip, marker: fixture.marker, count, useWebKit, anamorphic });
  const cdp = !useWebKit && !useFirefox ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  const cpu = async () => (await cdp.send("Performance.getMetrics")).metrics.find(m => m.name === "TaskDuration").value;
  const start = cdp ? await cpu() : 0;
  await action.press("Enter");
  await page.waitForFunction(() => window.reopenDone || window.reopen.missingPosters, undefined, { timeout: 30_000 });
  const sample = await page.evaluate(() => window.reopen);
  if (cdp) {
    sample.cpu = 1000 * (await cpu() - start);
    await cdp.detach();
  }
  if (anamorphic) {
    // Inspect the pixels after timing. An image can load at the right
    // dimensions even though drawing the video returned a black frame.
    const { strip, blankPoster } = await page.evaluate(() => window.inspectStrip());
    assert.equal(strip.length, 10);
    sample.blankPoster = blankPoster;
    sample.posterHash = createHash("sha256").update(strip[0]).digest("hex");
    sample.tailHash = createHash("sha256").update(strip.slice(1).join("")).digest("hex");
  } else if (!sample.missingPosters) {
    const { hashes, total, colored } = await page.evaluate(() => window.inspectPosters());
    assert.equal(total, count);
    assert.equal(hashes.length, 1, "Different posters from identical files");
    assert(colored, "Blank poster");
    sample.posterHash = hashes[0];
  }
  return sample;
}
