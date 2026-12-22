import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_ATTEMPTS, captureNativeVideoFrame, decodeFrameWithWebCodecs, decodeSettledFrame, PausedVideoSource, waitForDrawableFrame } from "./video-frame";
import { ScrubFrameCache, blobIdentity, scrubFrameKey } from "./scrub-frame-cache";

const notUsable = () => new DOMException("The image source is not usable.", "InvalidStateError");

function fakeVideo(readyState: number) {
  const video = document.createElement("video");
  Object.defineProperty(video, "readyState", { configurable: true, get: () => readyState });
  return {
    video,
    setReady(next: number) {
      readyState = next;
    },
  };
}

describe("captureNativeVideoFrame", () => {
  const bitmap = { width: 640, height: 360, close: vi.fn() } as unknown as ImageBitmap;
  let create: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    create = vi.fn();
    vi.stubGlobal("createImageBitmap", create);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("captures a ready frame in one call", async () => {
    const { video } = fakeVideo(4);
    create.mockResolvedValueOnce(bitmap);
    await expect(captureNativeVideoFrame(video)).resolves.toBe(bitmap);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("waits for a not-yet-drawable frame and retries instead of failing", async () => {
    const f = fakeVideo(1);
    create.mockRejectedValueOnce(notUsable()).mockResolvedValueOnce(bitmap);
    const pending = captureNativeVideoFrame(f.video);
    // Frame becomes drawable: the element fires loadeddata.
    f.setReady(2);
    f.video.dispatchEvent(new Event("loadeddata"));
    await Promise.resolve();
    f.video.dispatchEvent(new Event("seeked"));
    await expect(pending).resolves.toBe(bitmap);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("allows presentation to catch up when a ready element still has no current frame", async () => {
    vi.useFakeTimers();
    const { video } = fakeVideo(2);
    let presented = false;
    create.mockImplementation(async () => {
      if (!presented) throw notUsable();
      return bitmap;
    });
    const pending = captureNativeVideoFrame(video);
    setTimeout(() => { presented = true; }, 16);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBe(bitmap);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("gives up after the bounded number of attempts and rethrows", async () => {
    vi.useFakeTimers();
    const { video } = fakeVideo(4);
    create.mockRejectedValue(notUsable());
    const pending = captureNativeVideoFrame(video);
    const assertion = expect(pending).rejects.toThrow("not usable");
    await vi.runAllTimersAsync();
    await assertion;
    expect(create).toHaveBeenCalledTimes(CAPTURE_ATTEMPTS);
  });

  it("does not retry other errors", async () => {
    const { video } = fakeVideo(4);
    create.mockRejectedValueOnce(new TypeError("bad source"));
    await expect(captureNativeVideoFrame(video)).rejects.toThrow("bad source");
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("waitForDrawableFrame", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves immediately when a frame is drawable", async () => {
    await expect(waitForDrawableFrame(fakeVideo(2).video)).resolves.toBeUndefined();
  });

  it("resolves on timeout when no event arrives, and removes its listeners", async () => {
    vi.useFakeTimers();
    const { video } = fakeVideo(0);
    const remove = vi.spyOn(video, "removeEventListener");
    const pending = waitForDrawableFrame(video, 500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(pending).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(3);
  });
});

const mediabunny = vi.hoisted(() => ({
  sinkOptions: vi.fn(),
  display: { displayWidth: 1280, displayHeight: 720 },
  canDecode: vi.fn(async () => true),
  computeDuration: vi.fn(async () => 2),
  getCanvas: vi.fn(),
  dispose: vi.fn(),
  hasTrack: true,
}));
vi.mock("mediabunny", () => ({
  ALL_FORMATS: [],
  BlobSource: class {
    constructor(readonly blob: Blob) {}
  },
  Input: class {
    getPrimaryVideoTrack = async () => mediabunny.hasTrack
      ? { ...mediabunny.display, canDecode: mediabunny.canDecode, computeDuration: mediabunny.computeDuration } : null;
    [Symbol.dispose] = mediabunny.dispose;
  },
  CanvasSink: class {
    constructor(_track: unknown, options?: { poolSize?: number }) {
      mediabunny.sinkOptions(options);
    }
    getCanvas = mediabunny.getCanvas;
  },
}));

describe("decodeFrameWithWebCodecs", () => {
  const bitmap = { width: 2, height: 2, close: vi.fn() } as unknown as ImageBitmap;
  beforeEach(() => {
    mediabunny.hasTrack = true;
    mediabunny.canDecode.mockResolvedValue(true);
    mediabunny.getCanvas.mockReset();
    mediabunny.dispose.mockReset();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("decodes the frame at the requested time and disposes the input", async () => {
    mediabunny.getCanvas.mockResolvedValue({ canvas: document.createElement("canvas"), timestamp: 1, duration: 1 / 30 });
    await expect(decodeFrameWithWebCodecs(new Blob(["x"]), 1.25)).resolves.toBe(bitmap);
    expect(mediabunny.getCanvas).toHaveBeenCalledWith(1.25);
    expect(mediabunny.dispose).toHaveBeenCalledTimes(1);
  });

  it("returns null when there is no decodable video track, still disposing", async () => {
    mediabunny.canDecode.mockResolvedValue(false);
    await expect(decodeFrameWithWebCodecs(new Blob(["x"]), 0)).resolves.toBeNull();
    mediabunny.hasTrack = false;
    await expect(decodeFrameWithWebCodecs(new Blob(["x"]), 0)).resolves.toBeNull();
    expect(mediabunny.getCanvas).not.toHaveBeenCalled();
    expect(mediabunny.dispose).toHaveBeenCalledTimes(2);
  });

  it("clamps negative times to zero", async () => {
    mediabunny.getCanvas.mockResolvedValue(null);
    await expect(decodeFrameWithWebCodecs(new Blob(["x"]), -0.5)).resolves.toBeNull();
    expect(mediabunny.getCanvas).toHaveBeenCalledWith(0);
  });
});

describe("settled preview frames", () => {
  const source = new Blob(["source"]);
  const decoder = new PausedVideoSource();
  afterEach(() => decoder.clear());
  const current = () => false;
  const makeBitmap = () => ({ width: 2, height: 2, close: vi.fn() } as unknown as ImageBitmap);

  beforeEach(() => {
    mediabunny.hasTrack = true;
    mediabunny.canDecode.mockClear().mockResolvedValue(true);
    mediabunny.display = { displayWidth: 1280, displayHeight: 720 };
    mediabunny.sinkOptions.mockClear();
    mediabunny.dispose.mockClear();
    mediabunny.getCanvas.mockReset().mockResolvedValue({ canvas: document.createElement("canvas") });
    vi.stubGlobal("createImageBitmap", vi.fn(async () => makeBitmap()));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("reuses just one open track and releases it on relink and idle", async () => {
    (await decoder.decode(source, 1, current))!.close();
    (await decoder.decode(source, 2, current))!.close();
    expect(mediabunny.sinkOptions).toHaveBeenCalledOnce();
    expect(mediabunny.sinkOptions).toHaveBeenCalledWith({ poolSize: 1 });
    expect(decoder.idleCanvasBytes).toBe(1280 * 720 * 4);
    expect(mediabunny.canDecode).toHaveBeenCalledOnce();
    expect(mediabunny.dispose).not.toHaveBeenCalled();
    (await decoder.decode(new Blob(["new"]), 2, current))!.close();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    decoder.clear();
    decoder.clear();
    expect(mediabunny.dispose).toHaveBeenCalledTimes(2);
  });

  it("draws an available proxy sample without caching it under the original", async () => {
    const cache = new ScrubFrameCache(128);
    const pending = { blob: new Blob(["part"]), current: () => true, onUsed: vi.fn() };
    const canvas = document.createElement("canvas");
    mediabunny.getCanvas.mockResolvedValueOnce({ canvas, timestamp: 1, duration: 1 / 24 });
    (await decodeSettledFrame(source, 1.02, cache, decoder, current, undefined, pending))!.close();
    expect(pending.onUsed).toHaveBeenCalledOnce();
    expect(createImageBitmap).toHaveBeenCalledWith(canvas);
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    (await decodeSettledFrame(source, 1.02, cache, decoder, current))!.close();
    expect(mediabunny.getCanvas).toHaveBeenCalledTimes(2);
    (await decodeSettledFrame(source, 1.02, cache, decoder, current, undefined, pending))!.close();
    expect(mediabunny.getCanvas).toHaveBeenCalledTimes(2);
    expect(pending.onUsed).toHaveBeenCalledOnce();
    cache.clear();
  });

  it.each([2, 8])("skips decoding a partial video that ends before frame %s", async time => {
    const cache = new ScrubFrameCache(128);
    const pending = { blob: new Blob(["part"]), current: () => true, onUsed: vi.fn() };
    (await decodeSettledFrame(source, time, cache, decoder, current, undefined, pending))!.close();
    expect(mediabunny.getCanvas).toHaveBeenCalledOnce();
    expect(pending.onUsed).not.toHaveBeenCalled();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    cache.clear();
  });

  it("keeps the parsed original for distant cuts and checks each immutable prefix once", async () => {
    const cache = new ScrubFrameCache(128);
    const pending = { blob: new Blob(["part"]), current: () => true, onUsed: vi.fn() };
    mediabunny.computeDuration.mockClear();
    for (const time of [60, 30, 45]) {
      (await decodeSettledFrame(source, time, cache, decoder, current, undefined, pending))!.close();
    }
    expect(pending.onUsed).not.toHaveBeenCalled();
    expect(mediabunny.computeDuration).toHaveBeenCalledOnce();
    expect(mediabunny.canDecode).toHaveBeenCalledTimes(2); // One prefix, one original.
    expect(mediabunny.getCanvas).toHaveBeenCalledTimes(3);
    expect(mediabunny.dispose).toHaveBeenCalledOnce();

    // A new fragment makes a previously out-of-bounds time available.
    pending.blob = new Blob([pending.blob, "more"]);
    mediabunny.computeDuration.mockResolvedValueOnce(8);
    mediabunny.getCanvas.mockResolvedValueOnce({ canvas: document.createElement("canvas"), timestamp: 6, duration: 1 / 30 });
    (await decodeSettledFrame(source, 6, cache, decoder, current, undefined, pending))!.close();
    expect(pending.onUsed).toHaveBeenCalledOnce();
    expect(mediabunny.computeDuration).toHaveBeenCalledTimes(2);
    decoder.clear();
    expect(mediabunny.dispose).toHaveBeenCalledTimes(3);
    cache.clear();
  });

  it.each([NaN, Infinity])("uses the original when the partial duration is %s", async duration => {
    const cache = new ScrubFrameCache(128);
    const pending = { blob: new Blob(["part"]), current: () => true, onUsed: vi.fn() };
    mediabunny.computeDuration.mockResolvedValueOnce(duration);
    (await decodeSettledFrame(source, 1, cache, decoder, current, undefined, pending))!.close();
    expect(pending.onUsed).not.toHaveBeenCalled();
    expect(mediabunny.getCanvas).toHaveBeenCalledOnce();
    expect(cache.get(`exact:${blobIdentity(source)}:1`)).toBeTruthy();
    cache.clear();
  });

  it.each([0.53, 1.51, NaN])("rejects an out-of-range or undated proxy frame at %s", async timestamp => {
    const cache = new ScrubFrameCache(128);
    const pending = { blob: new Blob(["part"]), current: () => true, onUsed: vi.fn() };
    const canvas = document.createElement("canvas");
    mediabunny.getCanvas.mockResolvedValueOnce({ canvas, timestamp, duration: 1 / 24 });
    (await decodeSettledFrame(source, 1.5, cache, decoder, current, undefined, pending))!.close();
    expect(pending.onUsed).not.toHaveBeenCalled();
    // Different empty DOM canvases are structurally equal. Check identity.
    expect(vi.mocked(createImageBitmap).mock.calls.some(([image]) => image === canvas)).toBe(false);
    expect(mediabunny.getCanvas).toHaveBeenCalledTimes(2);
    cache.clear();
  });

  it("returns to the source if the partial output closes or cannot be parsed", async () => {
    for (const bad of [false, true]) {
      const cache = new ScrubFrameCache(128);
      const pending = { blob: new Blob(["part"]), current: vi.fn(() => true), onUsed: vi.fn() };
      if (bad) mediabunny.computeDuration.mockRejectedValueOnce(new Error("invalid mp4"));
      else mediabunny.getCanvas.mockImplementationOnce(async () => {
        pending.current.mockReturnValue(false);
        return { canvas: document.createElement("canvas"), timestamp: 1, duration: 0.1 };
      });
      (await decodeSettledFrame(source, 1, cache, decoder, current, undefined, pending))!.close();
      expect(pending.onUsed).not.toHaveBeenCalled();
      expect(cache.get(`exact:${blobIdentity(source)}:1`)).toBeTruthy();
      cache.clear();
    }
  });

  it("cannot restore an in-flight source after a project switch", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    mediabunny.getCanvas.mockImplementationOnce(async () => {
      await pending;
      return { canvas: document.createElement("canvas") };
    });
    const old = decoder.decode(source, 0, current);
    await vi.waitFor(() => expect(mediabunny.getCanvas).toHaveBeenCalledOnce());
    decoder.clear();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    (await decoder.decode(source, 3, current))!.close();
    finish();
    await expect(old).resolves.toBeNull();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    (await decoder.decode(source, 4, current))!.close();
    expect(mediabunny.canDecode).toHaveBeenCalledTimes(2);
  });

  it("stops a long seek on abort even when the next frame needs no decoder", async () => {
    let reject!: (error: Error) => void;
    mediabunny.getCanvas.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const stop = new AbortController();
    const cache = new ScrubFrameCache(128);
    const old = decodeSettledFrame(source, 6, cache, decoder, current, stop.signal);
    await vi.waitFor(() => expect(mediabunny.getCanvas).toHaveBeenCalledOnce());
    stop.abort();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    reject(new Error("Input disposed"));
    await expect(old).resolves.toBeNull();
    expect(cache.size).toBe(0);
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    await expect(decodeSettledFrame(source, 1, cache, decoder, current, stop.signal)).resolves.toBeNull();
    expect(mediabunny.getCanvas).toHaveBeenCalledOnce();
  });

  it("replaces an active decoder immediately and keeps the new track when the old read returns", async () => {
    let finish!: () => void;
    mediabunny.getCanvas.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ canvas: document.createElement("canvas") });
    }));
    const first = new AbortController();
    const old = decoder.decode(source, 7, current, first.signal);
    await vi.waitFor(() => expect(mediabunny.getCanvas).toHaveBeenCalledOnce());
    const latest = decoder.decode(source, 23, current);
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    (await latest)!.close();
    first.abort();
    finish();
    await expect(old).resolves.toBeNull();
    (await decoder.decode(source, 24, current))!.close();
    expect(mediabunny.canDecode).toHaveBeenCalledTimes(2);
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
  });

  it("does not retain a full-size UHD canvas after a seek or a surface after idle release", async () => {
    mediabunny.display = { displayWidth: 2160, displayHeight: 3840 };
    (await decoder.decode(source, 3, current))!.close();
    expect(mediabunny.sinkOptions).toHaveBeenCalledWith({ poolSize: 0 });
    expect(decoder.idleCanvasBytes).toBe(0);
    mediabunny.display = { displayWidth: 1080, displayHeight: 1920 };
    (await decoder.decode(new Blob(["HD"]), 2, current))!.close();
    expect(decoder.idleCanvasBytes).toBe(1920 * 1080 * 4);
    decoder.clear();
    expect(decoder.idleCanvasBytes).toBe(0);
  });

  it("keeps a decoder's canvas private until the bitmap copy has finished", async () => {
    let finish!: (frame: ImageBitmap) => void;
    const late = makeBitmap();
    vi.mocked(createImageBitmap).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const old = decoder.decode(source, 3, current);
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledOnce());
    const currentFrame = await decoder.decode(source, 4, current);
    expect(mediabunny.sinkOptions).toHaveBeenCalledTimes(2);
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    finish(late);
    await expect(old).resolves.toBeNull();
    expect(late.close).toHaveBeenCalledOnce();
    expect(currentFrame?.close).not.toHaveBeenCalled();
    currentFrame?.close();
    (await decoder.decode(source, 5, current))!.close();
    expect(mediabunny.sinkOptions).toHaveBeenCalledTimes(2);
  });

  it("closes a bitmap completed after cancellation without admitting it to the cache", async () => {
    const stop = new AbortController();
    const late = makeBitmap();
    vi.mocked(createImageBitmap).mockImplementationOnce(async () => {
      stop.abort();
      return late;
    });
    const cache = new ScrubFrameCache(128);
    await expect(decodeSettledFrame(source, 2, cache, decoder, current, stop.signal)).resolves.toBeNull();
    expect(late.close).toHaveBeenCalledOnce();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    expect(cache.size).toBe(0);
  });

  it("disposes a failed decoder so retry starts with a fresh source", async () => {
    mediabunny.getCanvas.mockRejectedValueOnce(notUsable());
    await expect(decoder.decode(source, 0, current)).rejects.toThrow();
    expect(mediabunny.dispose).toHaveBeenCalledOnce();
    (await decoder.decode(source, 0, current))!.close();
    expect(mediabunny.canDecode).toHaveBeenCalledTimes(2);
  });

  it("does not share pixels with a drag preview, a nearby timestamp or relinked footage", async () => {
    const cache = new ScrubFrameCache(128);
    const drag = makeBitmap();
    cache.set(scrubFrameKey(blobIdentity(source), 1, 30), drag);
    const first = await decodeSettledFrame(source, 1, cache, decoder, current);
    first!.close();
    expect(vi.mocked(createImageBitmap).mock.calls[1][0]).toBe(first);
    const again = await decodeSettledFrame(source, 1, cache, decoder, current);
    expect(again).not.toBe(first);
    const retained = vi.mocked(createImageBitmap).mock.calls[2][0] as ImageBitmap;
    expect(retained).not.toBe(first);
    expect(retained).not.toBe(drag);
    expect(retained.close).not.toHaveBeenCalled();
    again!.close();
    expect(mediabunny.getCanvas).toHaveBeenCalledTimes(1);
    (await decodeSettledFrame(source, 1.0001, cache, decoder, current))!.close();
    (await decodeSettledFrame(new Blob(["source"]), 1, cache, decoder, current))!.close();
    expect(mediabunny.getCanvas).toHaveBeenCalledTimes(3);
    cache.clear();
    expect(retained.close).toHaveBeenCalledOnce();
    expect(first!.close).toHaveBeenCalledOnce();
  });

  it("does not evict the entire drag history to store an oversized frame", async () => {
    const cache = new ScrubFrameCache(24);
    const frame = await decodeSettledFrame(source, 0, cache, decoder, current);
    expect(cache.size).toBe(0);
    expect(frame!.close).not.toHaveBeenCalled();
    frame!.close();
  });

  it("drops a pending copy when switching projects, and skips cancelled requests", async () => {
    const cache = new ScrubFrameCache(128);
    let stale = false;
    const copy = makeBitmap();
    vi.mocked(createImageBitmap).mockResolvedValueOnce(makeBitmap()).mockImplementationOnce(async () => {
      stale = true;
      return copy;
    });
    (await decodeSettledFrame(source, 0, cache, decoder, () => stale))!.close();
    expect(cache.size).toBe(0);
    expect(copy.close).toHaveBeenCalledOnce();
    expect(await decodeSettledFrame(source, 0, cache, decoder, () => stale)).toBeNull();
    expect(mediabunny.getCanvas).toHaveBeenCalledOnce();
  });

  it("still returns the decoded frame if the device cannot clone the bitmap", async () => {
    const cache = new ScrubFrameCache(128);
    const frame = makeBitmap();
    vi.mocked(createImageBitmap).mockResolvedValueOnce(frame).mockRejectedValueOnce(notUsable());
    expect(await decodeSettledFrame(source, 0, cache, decoder, current)).toBe(frame);
    expect(cache.size).toBe(0);
    frame.close();
  });
});
