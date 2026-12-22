import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { openEditor, seek, settle } from "./helpers";

const PROGRAM = 'canvas[aria-label^="Program frame"]';

/** Average RGB of the central 20% of the program canvas. */
async function centerColor(page: Page): Promise<[number, number, number]> {
  return page.evaluate((sel) => {
    const c = document.querySelector(sel) as HTMLCanvasElement;
    const t = document.createElement("canvas");
    t.width = c.width;
    t.height = c.height;
    const g = t.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(c, 0, 0);
    const w = Math.floor(c.width * 0.2);
    const h = Math.floor(c.height * 0.2);
    const d = g.getImageData(Math.floor((c.width - w) / 2), Math.floor((c.height - h) / 2), w, h).data;
    let r = 0, gr = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    return [r / n, gr / n, b / n];
  }, PROGRAM);
}

const frameHash = (page: Page) =>
  page.evaluate((sel) => {
    const c = document.querySelector(sel) as HTMLCanvasElement;
    const t = document.createElement("canvas");
    t.width = 48;
    t.height = 27;
    const g = t.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(c, 0, 0, 48, 27);
    const d = g.getImageData(0, 0, 48, 27).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0;
    return h;
  }, PROGRAM);

test.describe("Seek anchors: instant seek, exact final frame", () => {
  test("a paused UHD seek keeps the requested B picture and skips older disposable pictures", async ({ page }, info) => {
    // With a fixed I BBB P pattern and no B pyramid, frame 25 is not a
    // reference. Its neighbours are blue. Show the right frame even when
    // the decoder can avoid most earlier frames in this group of pictures.
    const movie = info.outputPath("one-red-frame.mp4");
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi",
      "-i", "color=blue:s=3840x2160:r=30:d=1.2",
      "-vf", "drawbox=c=red:t=fill:enable='eq(n,25)'",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast",
      "-x264-params", "keyint=60:scenecut=0:bframes=3:b-adapt=0:b-pyramid=none:slices=1",
      movie,
    ]);
    await openEditor(page, movie);
    await page.waitForFunction(() => performance.getEntriesByName("openreel:seek-anchors:done").length > 0);

    const probe = await page.evaluateHandle(() => {
      const decodes = new Map<VideoDecoder, number[]>();
      const { decode } = VideoDecoder.prototype;
      VideoDecoder.prototype.decode = function (chunk) {
        const frames = decodes.get(this) ?? [];
        frames.push(Math.round(chunk.timestamp * 30 / 1_000_000));
        decodes.set(this, frames);
        decode.call(this, chunk);
      };
      return {
        atTarget: () => [...decodes.values()].filter(frames => frames.includes(25)),
        restore: () => { VideoDecoder.prototype.decode = decode; },
      };
    });
    try {
      await seek(page, 25 / 30);
      await expect.poll(async () => {
        const [red, green, blue] = await centerColor(page);
        return red > 200 && green < 60 && blue < 60;
      }).toBe(true);
      // Require a single read with no earlier disposable pictures and no
      // second decoder retrying the entire GOP behind the first one.
      const reads = await probe.evaluate(handle => handle.atTarget());
      expect(reads).toHaveLength(1);
      expect(reads[0]).toContain(0);
      expect(reads[0].filter(n => n < 25 && n % 4 !== 0)).toEqual([]);
    } finally {
      await probe.evaluate(handle => handle.restore());
      await probe.dispose();
    }
    await seek(page, 24 / 30);
    await expect.poll(async () => (await centerColor(page))[2]).toBeGreaterThan(200);
  });

  test("replacing a stalled seek closes its decoder before the user leaves the clip", async ({ page }) => {
    await openEditor(page);
    await page.waitForFunction(() => performance.getEntriesByName("openreel:seek-anchors:done").length > 0);

    // Hold only the first post-import decode. The replacement goes through
    // Chromium's real WebCodecs decoder and must present a red frame.
    const pending = await page.evaluateHandle(() => {
      const { decode, flush } = VideoDecoder.prototype;
      const first: { codec?: VideoDecoder; waiting: boolean } = { waiting: false };
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      VideoDecoder.prototype.decode = function (packet) {
        first.codec ??= this;
        if (this !== first.codec) decode.call(this, packet);
      };
      VideoDecoder.prototype.flush = function () {
        if (this !== first.codec) return flush.call(this);
        first.waiting = true;
        return held;
      };
      return {
        stalled: () => first.waiting && first.codec?.state === "configured",
        closed: () => first.codec?.state === "closed",
        restore: () => {
          VideoDecoder.prototype.decode = decode;
          VideoDecoder.prototype.flush = flush;
          release();
        },
      };
    });
    try {
      await seek(page, 4.8);
      await expect.poll(() => pending.evaluate((codec) => codec.stalled())).toBe(true);
      await seek(page, 3);
      await expect.poll(() => pending.evaluate((codec) => codec.closed())).toBe(true);
      await expect(page.locator(PROGRAM)).toHaveAttribute("aria-label", "Program frame 00:00:03:00");
      const [r, g, b] = await centerColor(page);
      expect(r).toBeGreaterThan(200);
      expect(Math.max(g, b)).toBeLessThan(60);
    } finally {
      await pending.evaluate((codec) => codec.restore());
      await pending.dispose();
    }
    const settled = await frameHash(page);
    await settle(page, 500);
    expect(await frameHash(page)).toBe(settled);
  });

  test("the background anchor pass completes, and seeks always settle on the exact frame", async ({ page }) => {
    await openEditor(page);

    await expect
      .poll(
        () => page.evaluate(() => performance.getEntriesByName("openreel:seek-anchors:done").length),
        { timeout: 20_000, message: "seek anchor sampling never completed" },
      )
      .toBeGreaterThan(0);

    // Scene 2 (2-4 s) is solid red.
    await seek(page, 3);
    await settle(page, 600);
    const [r, g, b] = await centerColor(page);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeLessThan(60);
    expect(b).toBeLessThan(60);

    // Jump away and back several times; the settled frame must always be the exact one
    // and must not change again after it settles (no late approximation overwrite).
    for (const t of [5, 1, 3, 5, 3]) {
      await seek(page, t);
      await settle(page, 500);
      const settled = await frameHash(page);
      await settle(page, 600);
      expect(await frameHash(page)).toBe(settled);
      const [cr, cg] = await centerColor(page);
      if (t === 3) {
        expect(cr).toBeGreaterThan(200);
        expect(cg).toBeLessThan(60);
      } else {
        expect(cg > 60 || cr < 200).toBe(true);
      }
    }
  });
});
