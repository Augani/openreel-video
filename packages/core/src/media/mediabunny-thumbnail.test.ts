import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaImportService } from "./media-import-service";
import { MediaBunnyEngine } from "./mediabunny-engine";

const native = vi.hoisted(() => ({
  claim: vi.fn().mockResolvedValue(null),
  frame: vi.fn().mockResolvedValue(null),
}));
vi.mock("./native-frame-source", () => ({
  claimNativeSource: native.claim,
  NativeCanvasSink: class { getCanvas = native.frame; },
}));

function setup(frames = false) {
  const engine = new MediaBunnyEngine();
  const decoded: number[] = [];
  const dispose = vi.fn();
  const track = {
    displayWidth: 1920, displayHeight: 1080,
    canDecode: async () => true,
    getFirstTimestamp: async () => 1,
    computeDuration: async () => 7,
  };
  class CanvasSink {
    async *canvasesAtTimestamps(times: Iterable<number> | AsyncIterable<number>) {
      for await (const time of times) {
        decoded.push(time);
        if (frames && decoded.length > 1) throw new Error("decode failed");
        yield frames ? { timestamp: time, canvas: { width: 160, height: 90 } } : null;
      }
    }
  }
  Object.assign(engine, {
    mediabunny: { CanvasSink },
    createInput: async () => ({ getPrimaryVideoTrack: async () => track, [Symbol.dispose]: dispose }),
  });
  vi.spyOn(engine, "initialize").mockResolvedValue();
  return { service: new MediaImportService(engine), decoded, dispose };
}

describe("background filmstrip sampling", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["web", "native"])("releases partial %s results on a decoder failure", async path => {
    const { service, dispose } = setup(true);
    class Canvas {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob(); }
    }
    vi.stubGlobal("OffscreenCanvas", Canvas);
    if (path === "native") {
      native.claim.mockResolvedValueOnce({ duration: 6, frameRate: 30 });
      native.frame
        .mockResolvedValueOnce({ timestamp: 0, canvas: new Canvas() })
        .mockRejectedValueOnce(new Error("decode failed"));
    }
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:partial");
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await expect(service.generateThumbnailsForMedia(new Blob(), "video", { count: 3 }))
      .rejects.toThrow("decode failed");
    expect(create).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:partial");
    if (path === "web") expect(dispose).toHaveBeenCalledOnce();
  });

  it("checks each timestamp before requesting it and closes a replaced input", async () => {
    const { service, decoded, dispose } = setup();
    const seen: number[][] = [];
    await service.generateThumbnailsForMedia(new Blob(), "video", {
      count: 4,
      waitForIdle: async () => {
        seen.push([...decoded]);
        return decoded.length < 2;
      },
    });
    expect(seen).toEqual([[], [1], [1, 3]]);
    expect(decoded).toEqual([1, 3]);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("retains all timestamps for foreground requests", async () => {
    const { service, decoded, dispose } = setup();
    await service.generateThumbnailsForMedia(new Blob(), "video", { count: 4 });
    expect(decoded).toEqual([1, 3, 5, 7]);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("checks permission before every native frame", async () => {
    const { service } = setup();
    native.frame.mockClear();
    native.claim.mockResolvedValueOnce({ duration: 6, frameRate: 30 });
    const waitForIdle = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    await service.generateThumbnailsForMedia(new Blob(), "video", { count: 4, waitForIdle });
    expect(native.frame).toHaveBeenCalledOnce();
    expect(native.frame).toHaveBeenCalledWith(0);
    expect(waitForIdle).toHaveBeenCalledTimes(2);
  });
});
