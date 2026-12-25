/**
 * Run from the repository root with Chrome, FFmpeg (libx264) and pnpm dependencies installed.
 *   node apps/web/scripts/bench-export-decoder-retention.mjs [path-to-another-checkout]
 * Use the same driver for each revision. Counts track reachable canvas wrappers.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "vite";

const root = resolve(process.argv[2] ?? ".");
const [bundle] = await build({
  root, configFile: false, envFile: false, publicDir: false, logLevel: "error",
  build: {
    write: false, minify: false, target: "chrome120",
    lib: { entry: resolve(root, "packages/core/src/media/mediabunny-engine.ts"), name: "media", formats: ["iife"] },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
const clips = Array.from({ length: 12 }, (_, i) => execFileSync("ffmpeg", [
  "-nostdin", "-loglevel", "error", "-filter_threads", "1", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=2",
  "-vf", `hue=h=${i * 28}`, "-an", "-c:v", "libx264", "-threads", "1", "-g", "24", "-bf", "0", "-pix_fmt", "yuv420p",
  "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1",
]));

const browser = await chromium.launch({
  channel: "chrome", args: ["--disable-gpu", "--disable-accelerated-video-decode"],
});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // A secure context for WebCodecs with no server, disk fixtures or external requests.
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    const clip = clips[Number(path.slice(1))];
    return clip ? route.fulfill({ contentType: "video/mp4", body: clip }) : route.abort();
  });
  await page.goto("http://127.0.0.1/");
  await page.addScriptTag({ content: bundle.output.find((chunk) => chunk.isEntry).code });
  const cdp = await page.context().newCDPSession(page);
  const stats = await page.evaluate(async (count) => {
    const engine = new media.MediaBunnyEngine();
    const refs = [];
    async function digest(data) {
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
      return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
    }
    function hash(canvas) {
      if (!canvas) throw new Error("Decoder returned no frame");
      if (canvas.width !== 640 || canvas.height !== 360) throw new Error("Unexpected frame size");
      return digest(canvas.getContext("2d").getImageData(0, 0, 640, 360).data);
    }
    const decoders = [];
    let checks = 0;
    for (let i = 0; i < count; i++) {
      const file = await (await fetch("/" + i)).blob();
      const decoder = await engine.createExportDecoder(String(i), file, 640);
      if (!(decoder instanceof media.ExportFrameDecoder)) throw new Error("Expected a WebCodecs decoder");
      const close = decoder.closeIfIdle?.bind(decoder);
      if (close) decoder.closeIfIdle = () => { checks++; return close(); };
      decoders.push(decoder);
    }
    const probe = { engine, refs, hash };
    window.probe = probe;
    const hashes = [];
    for (let i = 0; i < count; i++) {
      for (let frame = 0; frame < 36; frame++) {
        const canvas = await engine.getExportDecoder(String(i)).getFrame(frame / 24);
        hashes.push(await hash(canvas));
        if (frame === 35) {
          refs.push(new WeakRef(canvas));
          if (i === 0) probe.held = canvas;
        }
        engine.closeIdleExportDecoders?.();
      }
    }
    const cursors = () => decoders.reduce((sum, decoder) => sum + decoder.cursorCount, 0);
    const result = { sources: count, samples: hashes.length, checks, cursors: cursors() };
    for (let i = 0; i < 30; i++) engine.closeIdleExportDecoders?.();
    probe.expected = hashes[35];
    const pixelsSha256 = await digest(new TextEncoder().encode(hashes.join("\n")));
    return { ...result, cursorsAfterGap: cursors(), pixelsSha256 };
  }, clips.length);

  async function retained() {
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    return page.evaluate(() => window.probe.refs.filter((ref) => ref.deref()).length);
  }
  const retainedWithCaller = await retained();
  assert.equal(await page.evaluate(async () => {
    const probe = window.probe;
    const intact = await probe.hash(probe.held) === probe.expected;
    probe.held = null;
    return intact;
  }), true, "A caller's frame changed while idle");
  const retainedWithoutCaller = await retained();
  assert.equal(await page.evaluate(async () => {
    const { engine, expected, hash } = window.probe;
    const resumed = await engine.getExportDecoder("0").getFrame(35 / 24);
    engine.disposeAllExportDecoders();
    return await hash(resumed) === expected;
  }), true, "The source changed when reopened");
  const retainedAfterDisposal = await retained();
  assert.equal(retainedAfterDisposal, 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ chrome: browser.version(), ...stats, retainedWithCaller, retainedWithoutCaller, retainedAfterDisposal }));
} finally {
  await browser.close();
}
