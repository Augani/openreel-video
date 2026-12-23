import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaImportService } from "./media-import-service";
import { MediaBunnyEngine } from "./mediabunny-engine";
import type { canSkipAvcPacket } from "./avc-seek";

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

  it.each(["good", "missing", "wrong time", "error", "foreground", "replaced"])(
    "uses a separate input to recover an incomplete AVC filmstrip (%s)", async scenario => {
      let replaced = false;
      const engine = new MediaBunnyEngine();
      const disposable = {
        type: "delta" as const, sequenceNumber: 2, timestamp: 0.2, duration: 0.1,
        data: new Uint8Array([0, 0, 0, 2, 1, 0xa8]), sideData: {},
      };
      type Input = { _openreelSkipPacket?: typeof canSkipAvcPacket };
      const attempts: boolean[] = [];
      const dispose = vi.fn();
      const inputs: Input[] = [];
      const createInput = async () => {
        const input: Input = {};
        inputs.push(input);
        return Object.assign(input, {
          [Symbol.dispose]: dispose,
          getPrimaryVideoTrack: async () => ({
            input, codec: "avc", displayWidth: 1920, displayHeight: 1080,
            canDecode: async () => true, canBeTransparent: async () => false,
            getFirstTimestamp: async () => 0, computeDuration: async () => 1,
            getDecoderConfig: async () => ({
              codec: "avc1.4d4033",
              description: new Uint8Array([1, 77, 64, 51, 255, 225, 0, 4, 103, 77, 64, 51, 1, 0, 2, 104, 235]),
            }),
          }),
        });
      };
      class CanvasSink {
        constructor(private track: { input: Input }) {}
        async *canvasesAtTimestamps(times: Iterable<number> | AsyncIterable<number>) {
          const skip = this.track.input._openreelSkipPacket?.(disposable, 3, [0, 1]) ?? false;
          attempts.push(skip);
          for await (const time of times) {
            if (skip && time === 1) {
              if (scenario === "replaced") replaced = true;
              if (scenario === "missing" || replaced) { yield null; continue; }
              if (scenario === "error") throw new Error("decode failed");
            }
            const wrong = skip && scenario === "wrong time" && time === 1;
            yield { timestamp: wrong ? 0.9 : time, canvas: { width: 160, height: 90 } };
          }
        }
      }
      Object.assign(engine, { mediabunny: { CanvasSink }, createInput });
      vi.stubGlobal("OffscreenCanvas", class {
        getContext() { return { drawImage() {} }; }
        async convertToBlob() { return new Blob(); }
      });
      let seq = 0;
      vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:" + ++seq);
      const revoke = vi.spyOn(URL, "revokeObjectURL");
      const background = scenario !== "foreground";
      const results = await engine.generateThumbnails(new Blob(), 2, 160, background ? async () => !replaced : undefined);
      const retry = ["missing", "wrong time", "error"].includes(scenario);
      expect(attempts).toEqual(retry ? [true, false] : [background]);
      expect(results.map(t => t.timestamp)).toEqual(replaced ? [] : [0, 1]);
      expect(dispose).toHaveBeenCalledTimes(attempts.length);
      expect(inputs.every(i => !i._openreelSkipPacket)).toBe(true);
      expect(revoke).toHaveBeenCalledTimes(scenario === "wrong time" ? 2 : retry || replaced ? 1 : 0);
      for (const result of results) expect(revoke).not.toHaveBeenCalledWith(result.dataUrl);
    },
  );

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
