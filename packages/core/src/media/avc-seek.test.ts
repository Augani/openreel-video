import { describe, expect, it, vi } from "vitest";
import type { CanvasSink, InputVideoTrack } from "mediabunny";
import { canSkipAvcPacket, filterAvcFilmstrip, pausedFrameReader, supportedAvcConfig } from "./avc-seek";

const packet = {
  sequenceNumber: 6, timestamp: 0.2, duration: 1 / 30,
  type: "delta" as const, data: new Uint8Array([0, 0, 0, 2, 1, 0xa8]), sideData: {},
};
const avcc = new Uint8Array([1, 0x4d, 0x40, 0x33, 0xff, 0xe1, 0, 4, 0x67, 0x4d, 0x40, 0x33, 1, 0, 2, 0x68, 0xeb]);
const config = { codec: "avc1.4d4033", description: avcc };

describe("selective AVC decoding for paused seeks", () => {
  it("accepts a single earlier non-reference slice with no other NAL or side data", () => {
    expect(canSkipAvcPacket(packet, 9, [0.3])).toBe(true);
    const segment = new Uint8Array([1, 2, ...packet.data, 3]).subarray(2, 8);
    expect(canSkipAvcPacket({ ...packet, data: segment }, 9, [0.3])).toBe(true);
  });

  it("keeps every reference picture and all other NAL headers", () => {
    for (let header = 0; header < 256; header++) {
      const data = packet.data.slice();
      data[4] = header;
      expect(canSkipAvcPacket({ ...packet, data }, 9, [0.3])).toBe(header === 1);
    }
  });

  it("keeps a target even if it is disposable and handles presentation order", () => {
    expect(canSkipAvcPacket(packet, 6, [0.3])).toBe(false);
    expect(canSkipAvcPacket(packet, 9, [0.2])).toBe(false);
    expect(canSkipAvcPacket(packet, 9, [0.22])).toBe(false);
    expect(canSkipAvcPacket(packet, 9, [0.1])).toBe(false);
    expect(canSkipAvcPacket(packet, 9, [0.3, 0.5])).toBe(false);
    expect(canSkipAvcPacket(packet, 9, [])).toBe(false);
    expect(canSkipAvcPacket({ ...packet, type: "key" }, 9, [0.3])).toBe(false);
    expect(canSkipAvcPacket({ ...packet, duration: 0 }, 9, [0.3])).toBe(false);
    expect(canSkipAvcPacket({ ...packet, sideData: { alpha: new Uint8Array([1]) } }, 9, [0.3])).toBe(false);
  });

  it("keeps truncated, compound and start-code packets", () => {
    for (let i = 0; i < packet.data.length; i++) {
      expect(canSkipAvcPacket({ ...packet, data: packet.data.slice(0, i) }, 9, [0.3])).toBe(false);
    }
    for (const data of [new Uint8Array([...packet.data, ...packet.data]), new Uint8Array([0, 0, 0, 1, 1, 0xff])]) {
      expect(canSkipAvcPacket({ ...packet, data }, 9, [0.3])).toBe(false);
    }
  });

  it("requires a compatible configuration and respects view boundaries", () => {
    expect(supportedAvcConfig(config)).toBe(true);
    expect(supportedAvcConfig({ ...config, description: avcc.buffer })).toBe(true);
    const view = new Uint8Array([9, ...avcc, 8]).subarray(1, avcc.length + 1);
    expect(supportedAvcConfig({ ...config, description: view })).toBe(true);
    expect(supportedAvcConfig({ ...config, codec: "avc3.4d4033" })).toBe(false);
    expect(supportedAvcConfig({ ...config, codec: "hev1" })).toBe(false);
    expect(supportedAvcConfig({ codec: config.codec })).toBe(false);
    expect(supportedAvcConfig(null)).toBe(false);
    for (let i = 0; i < avcc.length; i++) {
      expect(supportedAvcConfig({ ...config, description: avcc.slice(0, i) })).toBe(false);
    }
    for (const index of [0, 1, 4, 5, 6, 7, 8, 12, 13, 14, 15]) {
      const description = avcc.slice();
      description[index] ^= 1;
      expect(supportedAvcConfig({ ...config, description })).toBe(false);
    }
  });
});

describe("filmstrip packet selection", () => {
  async function setup(options: Partial<InputVideoTrack> = {}) {
    const input: { _openreelSkipPacket?: typeof canSkipAvcPacket } = {};
    const track = {
      input, codec: "avc", getDecoderConfig: async () => config, canBeTransparent: async () => false,
      ...options,
    } as unknown as InputVideoTrack;
    return { input, filter: await filterAvcFilmstrip(track) };
  }

  it("keeps every requested picture in a batch, including earlier B pictures", async () => {
    const { input, filter } = await setup();
    const skip = input._openreelSkipPacket!;
    for (const targets of [[0.2, 0.3], [0.1, 0.2, 0.3], [0.1, 0.205, 0.3], [0.1, 0.22], [], [0.1, 0.15]]) {
      expect(skip(packet, 9, targets)).toBe(false);
    }
    expect(skip({ ...packet, data: new Uint8Array([0, 0, 0, 2, 0x21, 0xa8]) }, 9, [0.1, 0.3])).toBe(false);
    expect(skip(packet, 6, [0.1, 0.3])).toBe(false);
    expect(skip(packet, 9, [0.1, Infinity])).toBe(false);
    expect(filter?.skipped).toBe(false);
    const targets = [0.1, 0.3];
    expect(skip(packet, 9, targets)).toBe(true);
    // The decoder removes targets as it delivers samples.
    targets.length = 0;
    expect(filter?.skipped).toBe(true);
    expect(filter?.complete([{ timestamp: 0.1 }, { timestamp: 0.4 }])).toBe(false);
    expect(filter?.complete([{ timestamp: 0.3 }, { timestamp: 0.1 }])).toBe(false);
    expect(filter?.complete([{ timestamp: 0.1 }, { timestamp: NaN }, { timestamp: 0.3 }])).toBe(false);
    expect(filter?.complete([{ timestamp: 0.1 }, { timestamp: 0.2999999 }])).toBe(true);
    filter?.dispose();
    expect(input._openreelSkipPacket).toBeUndefined();
  });

  it("disables filtering on non-AVC or transparent inputs and missing configuration", async () => {
    for (const options of [
      { codec: "hevc" as const }, { canBeTransparent: async () => true },
      { getDecoderConfig: async () => { throw new Error("no config"); } },
    ]) {
      const { filter, input } = await setup(options);
      expect(filter).toBeUndefined();
      expect(input._openreelSkipPacket).toBeUndefined();
    }
  });
});

describe("paused frame selection", () => {
  const current = () => false;
  const frame = { timestamp: 0.3, duration: 1 / 30 };

  async function reader(options: Partial<InputVideoTrack> = {}) {
    const input: { _openreelSkipPacket?: typeof canSkipAvcPacket } = {};
    const track = {
      input, codec: "avc", codedWidth: 3840, codedHeight: 2160,
      getDecoderConfig: async () => config, canBeTransparent: async () => false,
      ...options,
    } as unknown as InputVideoTrack;
    const getCanvas = vi.fn(async () => frame);
    const read = await pausedFrameReader(track, { getCanvas } as unknown as CanvasSink);
    return { read, input, getCanvas };
  }

  it("applies the filter only during the selected read", async () => {
    const { read, input, getCanvas } = await reader();
    getCanvas.mockImplementationOnce(async () => {
      expect(input._openreelSkipPacket?.(packet, 9, [0.3])).toBe(true);
      return frame;
    });
    expect(await read(0.3, current)).toBe(frame);
    expect(getCanvas).toHaveBeenCalledOnce();
    expect(input._openreelSkipPacket).toBeUndefined();
  });

  it.each(["error", "wrong time"])("retries a filtered %s once with every packet and leaves the filter off", async kind => {
    const { read, input, getCanvas } = await reader();
    getCanvas.mockImplementationOnce(async () => {
      expect(input._openreelSkipPacket?.(packet, 9, [0.3])).toBe(true);
      if (kind === "error") throw new Error("Decoder rejected the sequence");
      return { timestamp: 0, duration: 0.1 };
    });
    getCanvas.mockImplementation(async () => {
      expect(input._openreelSkipPacket).toBeUndefined();
      return frame;
    });
    await expect(read(0.3, current)).resolves.toBe(frame);
    await expect(read(0.3, current)).resolves.toBe(frame);
    expect(getCanvas).toHaveBeenCalledTimes(3);
  });

  it("does not retry a stopped read or a failure before the first omission", async () => {
    const { read, input, getCanvas } = await reader();
    getCanvas.mockImplementationOnce(async () => {
      expect(input._openreelSkipPacket?.(packet, 9, [0.3])).toBe(true);
      return { timestamp: 0, duration: 0.1 };
    });
    expect(await read(0.3, () => true)).toBeNull();
    expect(input._openreelSkipPacket).toBeUndefined();
    getCanvas.mockRejectedValueOnce(new Error("Invalid source"));
    await expect(read(0.3, current)).rejects.toThrow("Invalid source");
    expect(getCanvas).toHaveBeenCalledTimes(2);
    expect(input._openreelSkipPacket).toBeUndefined();
  });

  it("uses the unmodified decoder for other codecs, smaller video, alpha or unavailable metadata", async () => {
    const cases: Partial<InputVideoTrack>[] = [
      { codedHeight: 1080, codedWidth: 1920 }, { codec: "hevc" },
      { canBeTransparent: async () => true }, { getDecoderConfig: async () => null },
      { getDecoderConfig: async () => { throw new Error("Missing metadata"); } },
    ];
    for (const options of cases) {
      const { read, input, getCanvas } = await reader(options);
      getCanvas.mockImplementation(async () => {
        expect(input._openreelSkipPacket).toBeUndefined();
        return frame;
      });
      await expect(read(0.3, current)).resolves.toBe(frame);
    }
  });
});
