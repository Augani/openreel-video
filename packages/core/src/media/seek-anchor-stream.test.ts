import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleSeekAnchors, type SeekAnchor } from "./seek-anchor-sampler";
import type { canSkipAvcPacket } from "./avc-seek";

const media = vi.hoisted(() => ({ track: vi.fn(), decode: vi.fn(), packet: vi.fn(), close: vi.fn() }));

vi.mock("mediabunny", () => ({
  ALL_FORMATS: [],
  BlobSource: class {},
  Input: class {
    getPrimaryVideoTrack() { return media.track(this); }
    computeDuration() { return 1.5; }
    dispose() { media.close(); }
  },
  CanvasSink: class {
    canvasesAtTimestamps(times: AsyncIterable<number>) { return media.decode(times); }
  },
  EncodedPacketSink: class {
    getPacket = media.packet;
  },
}));

const packet = {
  sequenceNumber: 6, timestamp: 0.2, duration: 1 / 30,
  type: "delta" as const, data: new Uint8Array([0, 0, 0, 2, 1, 0xa8]), sideData: {},
};
const frame = (timestamp: number) => ({ timestamp, duration: 0.04, canvas: { timestamp } });

describe("streaming seek anchor decoding", () => {
  let input: { _openreelSkipPacket?: typeof canSkipAvcPacket };
  let timesRead: number[][];
  const onAnchor = vi.fn();
  const bitmap = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    timesRead = [];
    media.packet.mockImplementation(async (timestamp: number) => ({ timestamp }));
    vi.stubGlobal("createImageBitmap", bitmap.mockImplementation(async canvas => canvas));
    media.track.mockImplementation(source => {
      input = source;
      return {
        input, displayWidth: 1920, displayHeight: 1080, codec: "avc",
        canDecode: async () => true, canBeTransparent: async () => false,
        getDecoderConfig: async () => ({
          codec: "avc1.4d4033",
          description: new Uint8Array([1, 0x4d, 0x40, 0x33, 0xff, 0xe1, 0, 4, 0x67, 0x4d, 0x40, 0x33, 1, 0, 2, 0x68, 0xeb]),
        }),
      };
    });
    media.decode.mockImplementation(async function* (times: AsyncIterable<number>) {
      const requested: number[] = [];
      timesRead.push(requested);
      for await (const time of times) {
        requested.push(time);
        yield frame(time);
      }
    });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  const skip = () => input._openreelSkipPacket?.(packet, 20, [0, 0.5, 1]);
  const delivered = () => onAnchor.mock.calls.map(([anchor]) => [anchor.time, anchor.bitmap.timestamp]);

  it("streams the first picture before requesting the next one and removes the filter", async () => {
    let skipped = false;
    onAnchor.mockImplementation(({ time }: SeekAnchor) => {
      if (time === 0) {
        expect(timesRead).toEqual([[0]]);
        skipped = skip() === true;
      }
    });
    const result = await sampleSeekAnchors(new Blob(), { onAnchor });
    expect(skipped).toBe(true);
    expect(media.packet.mock.calls).toEqual([[0.5, { metadataOnly: true }], [1, { metadataOnly: true }]]);
    expect(result).toMatchObject({ completed: true, anchors: 3, width: 256, height: 144 });
    expect(delivered()).toEqual([[0, 0], [0.5, 0.5], [1, 1]]);
    expect(input._openreelSkipPacket).toBeUndefined();
    expect(media.close).toHaveBeenCalledOnce();
  });

  it("uses the exact indexed packet in gaps and at the end of a shorter video track", async () => {
    media.decode.mockImplementationOnce(async function* () {
      skip();
      yield frame(0);
      yield frame(0.4399999);
      yield frame(0.44);
    });
    media.packet.mockImplementation(async (t: number) => ({ timestamp: Math.min(t, 0.44) }));
    await sampleSeekAnchors(new Blob(), { onAnchor });
    expect(delivered()).toEqual([[0, 0], [0.5, 0.4399999], [1, 0.44]]);
    expect(media.decode).toHaveBeenCalledOnce();
  });

  it("does not query packet metadata when no picture has been skipped", async () => {
    media.decode.mockImplementationOnce(async function* () {
      yield null;
      yield frame(0.48);
      yield frame(1);
    });
    const result = await sampleSeekAnchors(new Blob(), { onAnchor });
    expect(result.anchors).toBe(2);
    expect(delivered()).toEqual([[0.5, 0.48], [1, 1]]);
    expect(media.packet).not.toHaveBeenCalled();
    expect(media.decode).toHaveBeenCalledOnce();
  });

  it("waits for a read-ahead request to finish before asking the worker to resume", async () => {
    let busy = false;
    let requests = 0;
    const waitUntilIdle = async () => {
      if (busy) throw Error("overlapping idle requests");
      if (++requests !== 3) return;
      busy = true;
      await new Promise(resolve => setTimeout(resolve, 10));
      busy = false;
    };
    media.decode.mockImplementationOnce(async function* (times: AsyncGenerator<number>) {
      await times.next();
      skip();
      yield frame(0);
      void times.next();
      yield null;
    });
    await sampleSeekAnchors(new Blob(), { onAnchor, waitUntilIdle });
    expect(timesRead).toEqual([[0.5, 1]]);
    expect(delivered()).toEqual([[0, 0], [0.5, 0.5], [1, 1]]);
  });

  it.each(["null", "late", "previous", "nan", "error", "short", "wrong", "lookup"])(
    "reopens an unfiltered decoder at the first unaccepted target on %s",
    async fault => {
      media.decode.mockImplementationOnce(async function* () {
        skip();
        yield frame(0);
        if (fault === "lookup") {
          media.packet.mockRejectedValueOnce(Error("lookup failed"));
          yield frame(0.5);
        }
        if (fault === "wrong") yield frame(0.49);
        if (fault === "error") throw Error("decode failed");
        if (fault === "short") return;
        if (fault === "null") yield null;
        if (fault === "previous") yield frame(0.46);
        if (fault === "late") yield frame(0.54);
        if (fault === "nan") yield frame(NaN);
        throw Error("read past the bad picture");
      });
      onAnchor.mockImplementation(({ time }: SeekAnchor) => {
        if (time > 0) expect(input._openreelSkipPacket).toBeUndefined();
      });
      const result = await sampleSeekAnchors(new Blob(), { onAnchor });
      expect(result.anchors).toBe(3);
      expect(timesRead).toEqual([[0.5, 1]]);
      expect(delivered()).toEqual([[0, 0], [0.5, 0.5], [1, 1]]);
      expect(media.close).toHaveBeenCalledOnce();
    },
  );

  it("propagates a decoder error before any skip or on the second attempt", async () => {
    media.decode.mockImplementationOnce(async function* () {
      yield frame(0);
      throw Error("first decode");
    });
    await expect(sampleSeekAnchors(new Blob(), { onAnchor })).rejects.toThrow("first decode");
    expect(media.decode).toHaveBeenCalledOnce();
    media.decode.mockImplementationOnce(async function* () { skip(); yield null; });
    media.decode.mockImplementationOnce(async function* () { yield null; throw Error("unfiltered"); });
    await expect(sampleSeekAnchors(new Blob(), { onAnchor })).rejects.toThrow("unfiltered");
    expect(media.decode).toHaveBeenCalledTimes(3);
    expect(input._openreelSkipPacket).toBeUndefined();
  });

  it("keeps failures in the consumer and idle callback out of decoder recovery", async () => {
    onAnchor.mockImplementationOnce(() => { skip(); throw Error("closed port"); });
    await expect(sampleSeekAnchors(new Blob(), { onAnchor })).rejects.toThrow("closed port");
    expect(media.decode).toHaveBeenCalledOnce();
    onAnchor.mockImplementationOnce(() => { skip(); });
    const waitUntilIdle = async () => {
      if (onAnchor.mock.calls.length > 1) throw Error("idle request");
    };
    await expect(sampleSeekAnchors(new Blob(), { onAnchor, waitUntilIdle })).rejects.toThrow("idle request");
    expect(media.decode).toHaveBeenCalledTimes(2);
    expect(input._openreelSkipPacket).toBeUndefined();
  });

  it("can cancel while waiting for permission to reopen a decoder", async () => {
    const abort = new AbortController();
    media.decode.mockImplementationOnce(async function* () { skip(); yield frame(0); yield null; });
    const waitUntilIdle = async () => { if (onAnchor.mock.calls.length) abort.abort(); };
    const result = await sampleSeekAnchors(new Blob(), { onAnchor, signal: abort.signal, waitUntilIdle });
    expect(result).toMatchObject({ completed: false, anchors: 1 });
    expect(media.decode).toHaveBeenCalledOnce();
    expect(input._openreelSkipPacket).toBeUndefined();
  });

  it("closes an untransferred bitmap on abort without retrying", async () => {
    const abort = new AbortController();
    const close = vi.fn();
    bitmap.mockImplementationOnce(async () => { skip(); abort.abort(); return { close }; });
    const result = await sampleSeekAnchors(new Blob(), { onAnchor, signal: abort.signal });
    expect(result).toMatchObject({ completed: false, anchors: 0 });
    expect(close).toHaveBeenCalledOnce();
    expect(onAnchor).not.toHaveBeenCalled();
    expect(media.decode).toHaveBeenCalledOnce();
    expect(media.close).toHaveBeenCalledOnce();
  });

  it("can cancel during timestamp verification without creating a bitmap", async () => {
    const abort = new AbortController();
    media.decode.mockImplementationOnce(async function* () { skip(); yield frame(0); });
    media.packet.mockImplementationOnce(async () => { abort.abort(); return { timestamp: 0 }; });
    const result = await sampleSeekAnchors(new Blob(), { onAnchor, signal: abort.signal });
    expect(result).toMatchObject({ completed: false, anchors: 0 });
    expect(bitmap).not.toHaveBeenCalled();
    expect(onAnchor).not.toHaveBeenCalled();
    expect(media.decode).toHaveBeenCalledOnce();
    expect(input._openreelSkipPacket).toBeUndefined();
  });
});
