import { vi } from "vitest";
import path from "node:path";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

vi.mock("../src/main/sidecar/ffmpeg-path", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/sidecar/ffmpeg-path")>();
  const bin = path.resolve(
    __dirname,
    "../resources/bin",
    actual.ffmpegRelativePath(process.platform, process.arch),
  );
  return { ...actual, resolveFfmpegPath: () => bin };
});

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tmpdir } from "node:os";
import { promises as fs, existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveFfmpegPath } from "../src/main/sidecar/ffmpeg-path";
import * as tempDir from "../src/main/temp-dir";
import {
  generateProxy,
  transcode,
  extractAudioWav,
  probeAudioStreams,
} from "../src/main/ipc/media";

const run = promisify(execFile);
const stamp = Date.now();
const src = path.join(tmpdir(), `openreel-media-src-${stamp}.mp4`);
const created: string[] = [src];

function ffprobePathFor(ffmpeg: string): string {
  return path.join(path.dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
}

async function probeText(target: string): Promise<{ usedFfprobe: boolean; text: string }> {
  const ffmpeg = resolveFfmpegPath();
  const ffprobe = ffprobePathFor(ffmpeg);
  if (existsSync(ffprobe)) {
    const { stdout } = await run(ffprobe, [
      "-v", "error",
      "-show_entries", "stream=codec_type,codec_name,width,height,sample_rate",
      "-of", "default=noprint_wrappers=1",
      target,
    ]);
    return { usedFfprobe: true, text: stdout };
  }
  try {
    await run(ffmpeg, ["-hide_banner", "-i", target]);
    return { usedFfprobe: false, text: "" };
  } catch (e) {
    return { usedFfprobe: false, text: (e as { stderr?: string }).stderr ?? "" };
  }
}

const ffmpegBin = path.resolve(
  __dirname,
  "../resources/bin",
  `${process.platform}-${process.arch}/${process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"}`,
);
const HAS_FFMPEG = existsSync(ffmpegBin);

describe.skipIf(!HAS_FFMPEG)("native media sidecar integration", () => {
  beforeAll(async () => {
    const ffmpeg = resolveFfmpegPath();
    // 1s 1280x720 30fps test video + 440Hz tone (stereo)
    await run(ffmpeg, [
      "-y",
      "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "1",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      src,
    ]);
    expect(existsSync(src)).toBe(true);
  }, 60000);

  afterAll(async () => {
    for (const f of created) await fs.rm(f, { force: true });
  });

  it("emits usable JPEGs while keeping both tracks in the regular preview", async () => {
    const frames: { time: number; jpeg: ArrayBuffer }[] = [];
    const { outPath } = await generateProxy({ srcPath: src, preset: "medium" }, {
      duration: 1, onFrame: (time, jpeg) => frames.push({ time, jpeg }),
    });
    created.push(outPath);
    expect(frames.map(f => f.time)).toEqual([0, 0.5]);
    const image = outPath + ".jpg";
    created.push(image);
    await fs.writeFile(image, new Uint8Array(frames[1].jpeg));
    const thumb = await probeText(image);
    expect(thumb.text).toMatch(/width=256|256x144/);
    const proxy = await probeText(outPath);
    expect(proxy.text).toMatch(/height=720|1280x720/);
    expect(proxy.text).toMatch(/codec_type=audio|Stream #.*Audio/);
  }, 90000);

  const channels = process.platform === "win32" ? ["jpeg"] : ["jpeg", "video"];
  it.each(channels)("removes an interrupted %s preview without retrying or touching the source", async kind => {
    const controller = new AbortController();
    const release = vi.spyOn(tempDir, "releaseTemp");
    try {
      await expect(generateProxy({ srcPath: src, preset: "medium" }, {
        duration: 1,
        onFrame: () => { if (kind === "jpeg") controller.abort(); },
        onFragment: kind === "video" ? part => { if (part.byteLength) controller.abort(); } : undefined,
      }, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
      expect(release).toHaveBeenCalledOnce();
      const [partial] = release.mock.calls[0];
      expect(tempDir.isTrackedTemp(partial)).toBe(false);
      expect(existsSync(partial)).toBe(false);
      expect(existsSync(src)).toBe(true);
    } finally {
      release.mockRestore();
    }
  }, 90000);

  it.skipIf(process.platform === "win32")("streams the same frames as the finished 720p MP4 while preserving audio and JPEGs", async () => {
    const ffmpeg = resolveFfmpegPath();
    const clip = path.join(tmpdir(), `openreel [clip]|'${stamp}.mp4`);
    created.push(clip);
    await run(ffmpeg, [
      "-y", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30000/1001",
      "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000",
      "-t", "2.5", "-c:v", "libx264", "-c:a", "aac", clip,
    ]);
    const parts: Buffer[] = [];
    const onFrame = vi.fn();
    const { outPath } = await generateProxy({ srcPath: clip, preset: "medium" }, {
      duration: 2.5, onFrame, onFragment: bytes => parts.push(Buffer.from(bytes)),
    });
    created.push(outPath);
    expect(onFrame).toHaveBeenCalled();
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every(part => part.byteLength > 0)).toBe(true);
    const partial = outPath + ".part.mp4";
    created.push(partial);
    const frames = async (input: string) => {
      const { stdout } = await run(ffmpeg, [
        "-loglevel", "error", "-i", input, "-map", "0:V:0", "-fps_mode", "passthrough", "-f", "framehash", "pipe:1",
      ]);
      return stdout.split("\n").filter(line => line && !line.startsWith("#"));
    };
    const full = await frames(outPath);
    expect(full.length).toBeGreaterThan(60);
    await fs.writeFile(partial, parts[0]);
    const first = await frames(partial);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(full.length);
    expect(first).toEqual(full.slice(0, first.length));
    await fs.writeFile(partial, Buffer.concat(parts));
    expect(await frames(partial)).toEqual(full);
    expect((await probeText(partial)).text).not.toMatch(/codec_type=audio|Stream #.*Audio/);
    expect((await probeText(outPath)).text).toMatch(/codec_type=audio|Stream #.*Audio/);

    // Reaching the preview byte limit and losing a receiver both close
    // just that pipe. The audio/video file must still finish in either case.
    const closed = vi.fn(() => { throw new Error("preview receiver closed"); });
    const remaining = await generateProxy({ srcPath: clip, preset: "medium" }, {
      duration: 2.5, onFrame: () => {}, onFragment: closed,
    });
    created.push(remaining.outPath);
    expect(closed).toHaveBeenCalledOnce();
    expect(await frames(remaining.outPath)).toHaveLength(full.length);
    expect((await probeText(remaining.outPath)).text).toMatch(/codec_type=audio|Stream #.*Audio/);
  }, 90000);

  it("generateProxy scales to the preset height with video+audio", async () => {
    const { outPath } = await generateProxy({ srcPath: src, preset: "low" });
    created.push(outPath);
    expect(existsSync(outPath)).toBe(true);
    const { usedFfprobe, text } = await probeText(outPath);
    if (usedFfprobe) {
      expect(text).toMatch(/codec_type=video/);
      expect(text).toMatch(/codec_type=audio/);
      expect(text).toMatch(/height=540/); // low preset = 540p
    } else {
      expect(text).toMatch(/Stream #.*Video/);
      expect(text).toMatch(/Stream #.*Audio/);
      expect(text).toMatch(/x540/); // scaled height 540
    }
    expect((await fs.stat(outPath)).size).toBeGreaterThan(0);
  }, 90000);

  it("transcode re-encodes to a valid mp4", async () => {
    const { outPath } = await transcode({
      srcPath: src,
      container: "mp4",
      videoBitrateKbps: 1500,
      audioBitrateKbps: 128,
    });
    created.push(outPath);
    expect(existsSync(outPath)).toBe(true);
    const { usedFfprobe, text } = await probeText(outPath);
    if (usedFfprobe) expect(text).toMatch(/codec_type=video/);
    else expect(text).toMatch(/Stream #.*Video/);
    expect((await fs.stat(outPath)).size).toBeGreaterThan(0);
  }, 90000);

  it("extractAudioWav produces a pcm_f32le 48kHz WAV", async () => {
    const { outPath } = await extractAudioWav({ srcPath: src });
    created.push(outPath);
    expect(existsSync(outPath)).toBe(true);
    expect(outPath.endsWith(".wav")).toBe(true);
    const { usedFfprobe, text } = await probeText(outPath);
    if (usedFfprobe) {
      expect(text).toMatch(/codec_type=audio/);
      expect(text).toMatch(/sample_rate=48000/);
    } else {
      expect(text).toMatch(/Stream #.*Audio/);
      expect(text).toMatch(/48000 Hz/);
    }
    expect((await fs.stat(outPath)).size).toBeGreaterThan(0);
  }, 90000);

  it("probeAudioStreams reports the source audio stream", async () => {
    const { streams } = await probeAudioStreams({ srcPath: src });
    expect(streams.length).toBeGreaterThanOrEqual(1);
    expect(streams[0].sampleRate).toBe(48000);
    expect(typeof streams[0].codec).toBe("string");
    expect(streams[0].channels).toBeGreaterThanOrEqual(1);
  }, 60000);
});
