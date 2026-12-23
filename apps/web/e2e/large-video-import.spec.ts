import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, readFileSync, statSync, truncateSync } from "node:fs";
import { test, expect } from "@playwright/test";
import type { useProjectStore } from "../src/stores/project-store";
import type { ThumbnailReply } from "../src/workers/preview-thumbnails.worker";
import { FIXTURE_PATH } from "./global-setup";
import { importInput, openEditor } from "./helpers";

type TestWindow = Window & {
  __openreelE2E: { project: typeof useProjectStore };
  filmstripUpdates: { count: number; poster: string | null }[];
};

// A sparse free-space box triggers the quick-import path without a huge fixture.
function padForQuickImport(file: string) {
  const size = statSync(file).size;
  const header = Buffer.alloc(8);
  const padding = 51 * 1024 ** 2;
  header.writeUInt32BE(padding);
  header.write("free", 4);
  appendFileSync(file, header);
  truncateSync(file, size + padding);
}

test("large imports show the first picture before filling the timeline strip", async ({ page }, info) => {
  test.setTimeout(150_000);
  const file = info.outputPath("large.mp4");
  copyFileSync(FIXTURE_PATH, file);
  padForQuickImport(file);

  await openEditor(page);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.filmstripUpdates = [];
    const unsubscribe = w.__openreelE2E.project.subscribe(({ project }) => {
      const item = project.mediaLibrary.items.find(m => m.name === "large.mp4");
      const count = item?.filmstripThumbnails?.length ?? 0;
      if (!item || !count || w.filmstripUpdates.at(-1)?.count === count) return;
      w.filmstripUpdates.push({ count, poster: item.thumbnailUrl });
      if (count > 1) unsubscribe();
    });
  });
  await importInput(page).setInputFiles(file);
  const card = page.getByLabel("Select media large.mp4");
  await expect(card).toBeVisible({ timeout: 45_000 });
  await page.waitForFunction(() => ((window as unknown as TestWindow).filmstripUpdates.at(-1)?.count ?? 0) > 1,
    undefined, { timeout: 30_000 });
  const updates = await page.evaluate(() => (window as unknown as TestWindow).filmstripUpdates);
  expect(updates[0].count).toBe(1);
  expect(updates[0].poster).toBeTruthy();
  expect(updates[1].poster).toBe(updates[0].poster);
  expect(updates[1].count).toBeGreaterThanOrEqual(8);
  await expect.poll(() => card.locator("img").first().evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});

// All three flashes land on non-reference B pictures. Missing one
// turns its thumbnail blue.
function makeFlashes(file: string) {
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=blue:s=640x360:r=30:d=4.5",
    "-vf", "drawbox=c=red:t=fill:enable='eq(n,15)+eq(n,45)+eq(n,75)'",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast",
    "-x264-params", "keyint=150:scenecut=0:bframes=3:b-adapt=0:b-pyramid=none:slices=1", file,
  ]);
}

test("the seek anchor worker preserves short flashes without decoding every picture", async ({ page }, info) => {
  const file = info.outputPath("flashes.mp4");
  makeFlashes(file);
  await openEditor(page);
  await page.waitForFunction(() => performance.getEntriesByName("openreel:seek-anchors:done").length > 0);
  const worker = page.workers().find(w => w.url().includes("preview-thumbnails.worker"));
  if (!worker) throw Error("Expected the preview thumbnail worker");

  const result = await worker.evaluate(async base64 => {
    const blob = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: "video/mp4" });
    const { port1, port2 } = new MessageChannel();
    const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
    const frames: number[] = [];
    const reds: number[] = [];
    const submitted: number[] = [];
    const { decode } = VideoDecoder.prototype;
    VideoDecoder.prototype.decode = function (chunk) {
      submitted.push(Math.round(chunk.timestamp * 30 / 1_000_000));
      decode.call(this, chunk);
    };
    try {
      const count = await new Promise<number>((resolve, reject) => {
        port1.onmessage = ({ data }: MessageEvent<ThumbnailReply>) => {
          if (data.type === "idle-request") port1.postMessage("idle");
          else if (data.type === "anchor") {
            const { bitmap, time } = data.anchor;
            ctx.drawImage(bitmap, 0, 0, 1, 1);
            bitmap.close();
            frames.push(time * 30);
            if (ctx.getImageData(0, 0, 1, 1).data[0] > 200) reds.push(time * 30);
          } else if (data.type === "done") resolve(data.result.anchors);
          else reject(Error(data.type === "error" ? data.message : "Unexpected worker reply"));
        };
        dispatchEvent(new MessageEvent("message", {
          data: { type: "anchors", blob, options: { maxWidth: 128 } }, ports: [port2],
        }));
      });
      return { count, frames, reds, submitted };
    } finally {
      VideoDecoder.prototype.decode = decode;
      port1.close();
      port2.close();
    }
  }, readFileSync(file).toString("base64"));

  expect(result.count).toBe(9);
  expect(result.frames).toEqual([0, 15, 30, 45, 60, 75, 90, 105, 120]);
  expect(result.reds).toEqual([15, 45, 75]);
  expect(result.submitted).toEqual(expect.arrayContaining(result.frames));
  expect(result.submitted.length).toBeLessThan(100);
});

test("filmstrips keep all requested B pictures in a shared group without decoding every frame", async ({ page }, info) => {
  test.setTimeout(120_000);
  const file = info.outputPath("flashes.mp4");
  makeFlashes(file);
  padForQuickImport(file);
  await openEditor(page);
  const probe = await page.evaluateHandle(() => {
    const reads = new Map<VideoDecoder, number[]>();
    const { decode } = VideoDecoder.prototype;
    VideoDecoder.prototype.decode = function (chunk) {
      const submitted = reads.get(this) ?? [];
      submitted.push(Math.round(chunk.timestamp * 30 / 1_000_000));
      reads.set(this, submitted);
      decode.call(this, chunk);
    };
    return {
      samples: () => [...reads.values()].filter(frames => frames.includes(75)),
      restore: () => { VideoDecoder.prototype.decode = decode; },
    };
  });
  try {
    await importInput(page).setInputFiles(file);
    await page.waitForFunction(() => {
      const { project } = (window as unknown as TestWindow).__openreelE2E.project.getState();
      return project.mediaLibrary.items.find(item => item.name === "flashes.mp4")?.filmstripThumbnails?.length === 10;
    }, undefined, { timeout: 45_000 });
    const frames = await page.evaluate(async () => {
      const { project } = (window as unknown as TestWindow).__openreelE2E.project.getState();
      const strip = project.mediaLibrary.items.find(item => item.name === "flashes.mp4")!.filmstripThumbnails!;
      return Promise.all(strip.map(async ({ timestamp, url }) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
        ctx.drawImage(image, 0, 0, 1, 1);
        const [r, , b] = ctx.getImageData(0, 0, 1, 1).data;
        return { frame: Math.round(timestamp * 30), color: r > 200 ? "red" : b > 200 ? "blue" : "other" };
      }));
    });
    expect(frames.map(f => f.frame)).toEqual([0, 15, 30, 45, 60, 75, 90, 105, 120, 134]);
    expect(frames.map(f => f.color)).toEqual(["blue", "red", "blue", "red", "blue", "red", "blue", "blue", "blue", "blue"]);
    const reads = await probe.evaluate(p => p.samples());
    expect(reads).toHaveLength(1);
    expect(reads[0]).toEqual(expect.arrayContaining([15, 45, 75]));
    expect(reads[0].length).toBeLessThan(100);
  } finally {
    await probe.evaluate(p => p.restore());
    await probe.dispose();
  }
});
