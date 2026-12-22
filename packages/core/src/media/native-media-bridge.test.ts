import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { registerNativeFrameProvider } from "./native-frame-source";
import {
  nativeMediaAvailable,
  proxyViaNative,
  transcodeViaNative,
  extractAudioWavViaNative,
  probeAudioStreamCountViaNative,
  NoAudioStreamError,
} from "./native-media-bridge";

/* eslint-disable @typescript-eslint/no-explicit-any */
const disk = new Map<string, Uint8Array>();
const writers = new Map<string, { path: string; chunks: { data: Uint8Array; pos: number }[] }>();
let counter = 0;

function installBridge(): void {
  counter = 0;
  const bridge: any = {
    platform: "desktop",
    fs: {
      tempFilePath: vi.fn(async (ext: string) => `/tmp/mat-${++counter}.${ext}`),
      openWrite: vi.fn(async (path: string) => {
        const id = `w${++counter}`;
        writers.set(id, { path, chunks: [] });
        return id;
      }),
      writeChunk: vi.fn(async (id: string, data: ArrayBuffer, pos: number) => {
        writers.get(id)!.chunks.push({ data: new Uint8Array(data), pos });
      }),
      closeWrite: vi.fn(async (id: string) => {
        const w = writers.get(id)!;
        const total = w.chunks.reduce((m, c) => Math.max(m, c.pos + c.data.byteLength), 0);
        const out = new Uint8Array(total);
        for (const c of w.chunks) out.set(c.data, c.pos);
        disk.set(w.path, out);
        writers.delete(id);
      }),
      releaseTemp: vi.fn(async () => true),
      readFileBytes: vi.fn(async (path: string) => {
        const b = disk.get(path) ?? new Uint8Array();
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }),
    },
    media: {
      generateProxy: vi.fn(async () => {
        disk.set("/tmp/proxy.mp4", new Uint8Array([1, 2, 3]));
        return { outPath: "/tmp/proxy.mp4" };
      }),
      transcode: vi.fn(async () => {
        disk.set("/tmp/tc.webm", new Uint8Array([4, 5]));
        return { outPath: "/tmp/tc.webm" };
      }),
      extractAudioWav: vi.fn(async () => {
        disk.set("/tmp/a.wav", new Uint8Array([9]));
        return { outPath: "/tmp/a.wav" };
      }),
      probeAudioStreams: vi.fn(async () => ({
        streams: [{ index: 1, codec: "aac", channels: 2, sampleRate: 48000 }],
      })),
    },
  };
  (globalThis as any).openreel = bridge;
}

function bridgeMock(): any {
  return (globalThis as any).openreel;
}

beforeEach(() => {
  disk.clear();
  writers.clear();
  installBridge();
});
afterEach(() => {
  registerNativeFrameProvider(null);
  delete (globalThis as any).openreel;
});

describe("native-media-bridge", () => {
  it("nativeMediaAvailable is true only when a desktop bridge is present", () => {
    expect(nativeMediaAvailable()).toBe(true);
    delete (globalThis as any).openreel;
    expect(nativeMediaAvailable()).toBe(false);
  });

  it("reads a picked H.264 file in place for preview, audio and transcoding", async () => {
    const bridge = bridgeMock();
    const src = new File(["camera video"], "Shot 01.mp4", { type: "video/mp4" });
    const srcPath = "/Volumes/Camera A/Shot 01.mp4";
    bridge.fs.pathForFile = vi.fn((file: File) => (file === src ? srcPath : ""));
    const proxy = await proxyViaNative(src, "medium");
    await extractAudioWavViaNative(src);
    await probeAudioStreamCountViaNative(src);
    await transcodeViaNative(src, { container: "webm", videoBitrateKbps: 2000, audioBitrateKbps: 128 });
    expect(new Uint8Array(await proxy.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(bridge.media.generateProxy).toHaveBeenCalledWith({ srcPath, preset: "medium" });
    expect(bridge.media.probeAudioStreams).toHaveBeenCalledWith({ srcPath });
    expect(bridge.media.extractAudioWav).toHaveBeenCalledWith(expect.objectContaining({ srcPath }));
    expect(bridge.media.transcode).toHaveBeenCalledWith(expect.objectContaining({ srcPath }));
    expect(bridge.fs.tempFilePath).not.toHaveBeenCalled();
    expect(bridge.fs.writeChunk).not.toHaveBeenCalled();
    expect(bridge.fs.releaseTemp).toHaveBeenCalledWith("/tmp/proxy.mp4");
    expect(bridge.fs.releaseTemp).not.toHaveBeenCalledWith(srcPath);
  });

  it("passes the preview subscription to its own native job only", async () => {
    const bridge = bridgeMock();
    const file = new File(["video"], "video.mp4");
    bridge.fs.pathForFile = vi.fn(() => "/picked/video.mp4");
    const preview = { duration: 10, onFrame: vi.fn() };
    await proxyViaNative(file, "medium", preview);
    await proxyViaNative(file, "low");
    expect(bridge.media.generateProxy.mock.calls).toEqual([
      [{ srcPath: "/picked/video.mp4", preset: "medium" }, preview],
      [{ srcPath: "/picked/video.mp4", preset: "low" }],
    ]);
  });

  it("cancels the matching native proxy, discards late output and releases only the temporary file", async () => {
    const bridge = bridgeMock();
    const src = new File(["video"], "video.mp4");
    bridge.fs.pathForFile = vi.fn(() => "/picked/video.mp4");
    bridge.media.cancelProxy = vi.fn(async () => true);
    const controller = new AbortController();
    bridge.media.generateProxy.mockImplementationOnce(async () => {
      controller.abort();
      return { outPath: "/tmp/late.mp4" };
    });
    await expect(proxyViaNative(src, "medium", undefined, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    const { jobId } = bridge.media.generateProxy.mock.calls[0][0];
    expect(jobId).toEqual(expect.any(String));
    expect(bridge.media.cancelProxy).toHaveBeenCalledWith(jobId);
    expect(bridge.fs.readFileBytes).not.toHaveBeenCalled();
    expect(bridge.fs.releaseTemp.mock.calls).toEqual([["/tmp/late.mp4"]]);
    await expect(proxyViaNative(src, "medium", undefined, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(bridge.media.generateProxy).toHaveBeenCalledOnce();
  });

  it("removes its cancellation listener when the job completes", async () => {
    const bridge = bridgeMock();
    bridge.fs.pathForFile = vi.fn(() => "/picked/video.mp4");
    bridge.media.cancelProxy = vi.fn(async () => false);
    const controller = new AbortController();
    await proxyViaNative(new File(["v"], "video.mp4"), "medium", undefined, controller.signal);
    controller.abort();
    expect(bridge.media.cancelProxy).not.toHaveBeenCalled();
  });

  it("cancels a sole temporary input writer and allows a fresh request for that source", async () => {
    const bridge = bridgeMock();
    const blob = new Blob(["unmapped source"]);
    const controller = new AbortController();
    bridge.fs.abortWrite = vi.fn(async (id: string) => writers.delete(id));
    let finish!: () => void;
    bridge.fs.writeChunk.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const job = proxyViaNative(blob, "medium", undefined, controller.signal);
    await vi.waitFor(() => expect(bridge.fs.writeChunk).toHaveBeenCalledOnce());
    controller.abort();
    await expect(job).rejects.toMatchObject({ name: "AbortError" });
    finish();
    await vi.waitFor(() => expect(bridge.fs.abortWrite).toHaveBeenCalledOnce());
    expect(bridge.media.generateProxy).not.toHaveBeenCalled();
    await expect(proxyViaNative(blob, "medium")).resolves.toHaveProperty("size", 3);
    expect(bridge.fs.tempFilePath).toHaveBeenCalledTimes(2);
    expect(writers.size).toBe(0);
  });

  it("keeps a shared source copy going for another caller when the preview is cancelled", async () => {
    const bridge = bridgeMock();
    const blob = new Blob(["unmapped source"]);
    const controller = new AbortController();
    let finish!: () => void;
    bridge.fs.writeChunk.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const job = proxyViaNative(blob, "medium", undefined, controller.signal);
    const probe = probeAudioStreamCountViaNative(blob);
    await vi.waitFor(() => expect(bridge.fs.writeChunk).toHaveBeenCalledOnce());
    controller.abort();
    await expect(job).rejects.toMatchObject({ name: "AbortError" });
    finish();
    await expect(probe).resolves.toBe(1);
    expect(bridge.fs.tempFilePath).toHaveBeenCalledOnce();
    expect(bridge.media.generateProxy).not.toHaveBeenCalled();
  });

  it("retains a native decoder's existing source for formats such as ProRes", async () => {
    const bridge = bridgeMock();
    const srcPath = "/Volumes/Camera/shot.mov";
    registerNativeFrameProvider({
      claim: async () => ({ id: srcPath, width: 3840, height: 2160, frameRate: 24, duration: 5, codec: "prores" }),
      getFrame: async () => null,
    });
    bridge.fs.pathForFile = vi.fn();
    await proxyViaNative(new File(["video"], "shot.mov"), "medium");
    expect(bridge.media.generateProxy).toHaveBeenCalledWith({ srcPath, preset: "medium" });
    expect(bridge.fs.pathForFile).not.toHaveBeenCalled();
    expect(bridge.fs.tempFilePath).not.toHaveBeenCalled();
  });

  it("keeps a generated File's own bytes if its name matches a picked file", async () => {
    const bridge = bridgeMock();
    const picked = new File(["original"], "clip.mp4");
    const generated = new File(["retimed"], picked.name);
    bridge.fs.pathForFile = vi.fn((file: File) => (file === picked ? "/original/clip.mp4" : ""));
    await proxyViaNative(picked, "medium");
    await proxyViaNative(generated, "medium");
    const copied = bridge.media.generateProxy.mock.calls[1][0].srcPath;
    expect(new TextDecoder().decode(disk.get(copied))).toBe("retimed");
    expect(bridge.fs.tempFilePath).toHaveBeenCalledTimes(1);
  });

  it("falls back to a copy if the preload cannot resolve a File and never resolves slices", async () => {
    const bridge = bridgeMock();
    const file = new File(["abcdefgh"], "take.mp4");
    bridge.fs.pathForFile = vi.fn(() => {
      throw new Error("not disk-backed");
    });
    await proxyViaNative(file, "medium");
    await proxyViaNative(file.slice(2, 5), "medium");
    expect(bridge.fs.pathForFile).toHaveBeenCalledTimes(1);
    const paths = bridge.media.generateProxy.mock.calls.map(([args]: [{ srcPath: string }]) => args.srcPath);
    expect(paths.map((p: string) => new TextDecoder().decode(disk.get(p)))).toEqual(["abcdefgh", "cde"]);
  });

  it("surfaces a native job failure without repeating it or deleting the picked input", async () => {
    const bridge = bridgeMock();
    bridge.fs.pathForFile = () => "/volume/clip.mp4";
    bridge.media.generateProxy.mockRejectedValueOnce(new Error("encoder failed"));
    await expect(proxyViaNative(new File(["video"], "clip.mp4"), "medium")).rejects.toThrow("encoder failed");
    expect(bridge.media.generateProxy).toHaveBeenCalledTimes(1);
    expect(bridge.fs.openWrite).not.toHaveBeenCalled();
    expect(bridge.fs.releaseTemp).not.toHaveBeenCalled();
  });

  it("proxyViaNative materializes the source, calls generateProxy with the temp path, returns a Blob", async () => {
    const src = new File([new Uint8Array([7, 7, 7, 7])], "in.mp4", { type: "video/mp4" });
    const blob = await proxyViaNative(src, "low");
    const o = bridgeMock();
    expect(o.fs.openWrite).toHaveBeenCalled();
    expect(o.media.generateProxy).toHaveBeenCalledWith(
      expect.objectContaining({ preset: "low", srcPath: expect.stringContaining("/tmp/mat-") }),
    );
    const matPath = o.media.generateProxy.mock.calls[0][0].srcPath as string;
    expect(Array.from(disk.get(matPath)!)).toEqual([7, 7, 7, 7]); // materialized bytes == source
    expect(blob.type).toBe("video/mp4");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("transcodeViaNative returns a Blob with the container mime", async () => {
    const blob = await transcodeViaNative(new File([new Uint8Array([1, 2])], "in.mp4"), {
      container: "webm",
      videoBitrateKbps: 2000,
      audioBitrateKbps: 128,
    });
    expect(bridgeMock().media.transcode).toHaveBeenCalledWith(
      expect.objectContaining({ container: "webm", videoBitrateKbps: 2000 }),
    );
    expect(blob.type).toBe("video/webm");
  });

  it("extractAudioWavViaNative returns a wav Blob", async () => {
    const blob = await extractAudioWavViaNative(new File([new Uint8Array([1])], "in.mp4"));
    expect(blob.type).toBe("audio/wav");
  });

  it("extractAudioWavViaNative throws NoAudioStreamError when the source has no audio (no failing ffmpeg spawn)", async () => {
    bridgeMock().media.probeAudioStreams = vi.fn(async () => ({ streams: [] }));
    await expect(
      extractAudioWavViaNative(new File([new Uint8Array([1])], "silent.mp4")),
    ).rejects.toBeInstanceOf(NoAudioStreamError);
    expect(bridgeMock().media.extractAudioWav).not.toHaveBeenCalled();
  });

  it("extractAudioWavViaNative throws NoAudioStreamError when the requested stream index is out of range", async () => {
    await expect(
      extractAudioWavViaNative(new File([new Uint8Array([1])], "in.mp4"), 3),
    ).rejects.toBeInstanceOf(NoAudioStreamError);
    expect(bridgeMock().media.extractAudioWav).not.toHaveBeenCalled();
  });

  it("probeAudioStreamCountViaNative returns the stream count", async () => {
    expect(await probeAudioStreamCountViaNative(new File([new Uint8Array([1])], "in.mp4"))).toBe(1);
  });

  it("materializes a blob once across probe and extract", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "video/mp4" });
    await probeAudioStreamCountViaNative(blob);
    await extractAudioWavViaNative(blob);
    expect(bridgeMock().fs.tempFilePath).toHaveBeenCalledTimes(1);
    const other = new Blob([new Uint8Array([5])], { type: "video/mp4" });
    await probeAudioStreamCountViaNative(other);
    expect(bridgeMock().fs.tempFilePath).toHaveBeenCalledTimes(2);
  });

  it("retries materialization after a failed write", async () => {
    const blob = new Blob([new Uint8Array([1])], { type: "video/mp4" });
    bridgeMock().fs.openWrite.mockRejectedValueOnce(new Error("disk full"));
    await expect(probeAudioStreamCountViaNative(blob)).rejects.toThrow("disk full");
    await expect(probeAudioStreamCountViaNative(blob)).resolves.toBe(1);
  });

  it("releases the oldest input copy once more than three are cached", async () => {
    const blobs = Array.from({ length: 5 }, (_, i) => new Blob([new Uint8Array([i])], { type: "video/mp4" }));
    for (const b of blobs) await probeAudioStreamCountViaNative(b);
    const o = bridgeMock();
    expect(o.fs.tempFilePath).toHaveBeenCalledTimes(5);
    // Copies cached by earlier tests may also be evicted, so check this test's own paths.
    const created = (await Promise.all(o.fs.tempFilePath.mock.results.map((r: { value: Promise<string> }) => r.value))) as string[];
    const released: string[] = o.fs.releaseTemp.mock.calls.map((c: string[]) => c[0]);
    expect(released).toEqual(expect.arrayContaining(created.slice(0, 2)));
    for (const kept of created.slice(2)) expect(released).not.toContain(kept);
    // The newest three stay cached and are reused.
    await probeAudioStreamCountViaNative(blobs[4]);
    expect(o.fs.tempFilePath).toHaveBeenCalledTimes(5);
  });

  it("does not release an evicted input copy while a job is still using it", async () => {
    const o = bridgeMock();
    let finish!: () => void;
    o.media.generateProxy = vi.fn(async () => {
      await new Promise<void>((r) => (finish = r));
      disk.set("/tmp/proxy.mp4", new Uint8Array([1]));
      return { outPath: "/tmp/proxy.mp4" };
    });
    const first = new Blob([new Uint8Array([1])], { type: "video/mp4" });
    const running = proxyViaNative(first, "low");
    await vi.waitFor(() => expect(o.media.generateProxy).toHaveBeenCalled());
    for (let i = 0; i < 3; i++) await probeAudioStreamCountViaNative(new Blob([new Uint8Array([i])], { type: "video/mp4" }));
    const firstPath = o.media.generateProxy.mock.calls[0][0].srcPath as string;
    expect(o.fs.releaseTemp).not.toHaveBeenCalledWith(firstPath);
    finish();
    await running;
    await vi.waitFor(() => expect(o.fs.releaseTemp).toHaveBeenCalledWith(firstPath));
  });
});
