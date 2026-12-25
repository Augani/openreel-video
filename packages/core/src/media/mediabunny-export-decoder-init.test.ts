import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("mediabunny", () => {
  class Input {
    async getPrimaryVideoTrack() {
      return { displayWidth: 640, displayHeight: 360, canDecode: async () => true };
    }
  }
  class CanvasSink {
    async *canvases() {
      yield { canvas: new OffscreenCanvas(640, 360), timestamp: 0, duration: 1 };
    }
  }
  return { Input, ALL_FORMATS: [], BlobSource: class {}, CanvasSink };
});

import { ExportFrameDecoder, MediaBunnyEngine } from "./mediabunny-engine";

function stubCanvas() {
  vi.stubGlobal("OffscreenCanvas", class {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return { clearRect() {}, drawImage() {} }; }
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * A queued export retried from its snapshot runs on a fresh page where nothing imported media, so the
 * MediaBunny engine was never initialized. createExportDecoder used to throw there (the export swallowed
 * it), every frame fell back to getFrameAtTime and restarted a decoder at the previous keyframe: a
 * 60 s long-GOP export ran at 0.04x realtime instead of 1x+.
 */
describe("MediaBunnyEngine.createExportDecoder on a fresh engine", () => {
  it("initializes the engine itself and returns a reusable sequential decoder", async () => {
    const engine = new MediaBunnyEngine();
    expect(engine.isAvailable()).toBe(false);

    const blob = new Blob(["video"]);
    const decoder = await engine.createExportDecoder("media-1", blob, 640);

    expect(decoder).not.toBeNull();
    expect(engine.isAvailable()).toBe(true);
    expect(engine.getExportDecoder("media-1")).toBe(decoder);
    // A second request reuses the decoder (and its decode cursors) instead of building another.
    expect(await engine.createExportDecoder("media-1", blob, 640)).toBe(decoder);
  });

  it("only checks decoders used by the renderer and stops checking idle ones", async () => {
    stubCanvas();
    const idle = vi.spyOn(ExportFrameDecoder.prototype, "closeIfIdle");
    const engine = new MediaBunnyEngine();
    const blob = new Blob(["video"]);
    await engine.createExportDecoder("future", blob);
    // Scene detection and tracking read the handle directly, outside the export clock.
    const analysis = (await engine.createExportDecoder("analysis", blob))!;
    const sample = await analysis.getFrame(0);
    await engine.createExportDecoder("visible", blob);
    const first = await engine.getExportDecoder("visible")!.getFrame(0);
    expect(first).not.toBeNull();
    for (let i = 0; i <= ExportFrameDecoder.MAX_IDLE_FRAMES; i++) engine.closeIdleExportDecoders();
    expect(idle).toHaveBeenCalledTimes(ExportFrameDecoder.MAX_IDLE_FRAMES + 1);
    idle.mockClear();
    engine.closeIdleExportDecoders();
    expect(idle).not.toHaveBeenCalled();
    expect(await analysis.getFrame(0)).toBe(sample);

    const resumed = await engine.getExportDecoder("visible")!.getFrame(0);
    expect(resumed).not.toBeNull();
    expect(resumed).not.toBe(first);
    engine.closeIdleExportDecoders();
    expect(idle).toHaveBeenCalledOnce();
    engine.disposeExportDecoder("visible");
    await engine.getExportDecoder("future")!.getFrame(0);
    engine.closeIdleExportDecoders();
    expect(idle).toHaveBeenCalledTimes(2);
    engine.disposeAllExportDecoders();
    engine.closeIdleExportDecoders();
    expect(idle).toHaveBeenCalledTimes(2);
  });

  it("bounds idle checks by recent cuts even with 1,000 registered sources", async () => {
    stubCanvas();
    const engine = new MediaBunnyEngine();
    const blob = new Blob(["video"]);
    for (let i = 0; i < 1000; i++) await engine.createExportDecoder(String(i), blob);
    const analysis = (await engine.createExportDecoder("analysis", blob))!;
    await analysis.getFrame(0);
    const idle = vi.spyOn(ExportFrameDecoder.prototype, "closeIfIdle");
    const framesPerCut = 40;
    for (let cut = 0; cut < 150; cut++) {
      for (let frame = 0; frame < framesPerCut; frame++) {
        await engine.getExportDecoder(String(cut))!.getFrame(frame / 60);
        engine.closeIdleExportDecoders();
      }
      // Only the current clip and, briefly, its predecessor need checks.
      const previous = cut === 0 ? 0 : ExportFrameDecoder.MAX_IDLE_FRAMES;
      expect(idle.mock.calls.length).toBeLessThanOrEqual(framesPerCut + previous);
      idle.mockClear();
    }
    for (let i = 0; i < ExportFrameDecoder.MAX_IDLE_FRAMES; i++) engine.closeIdleExportDecoders();
    idle.mockClear();
    for (let i = 0; i < 90; i++) engine.closeIdleExportDecoders();
    expect(idle).not.toHaveBeenCalled();
    engine.disposeAllExportDecoders();
  });
});
