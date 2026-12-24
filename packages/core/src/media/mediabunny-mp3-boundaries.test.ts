import { describe, expect, it } from "vitest";
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from "mediabunny";

// MPEG-2.5 Layer III at 8 kbps. The two sync bytes are ff e3. If the last
// payload byte is ff, reading one byte early sees a plausible ff ff e3 header
// for a 488-byte MPEG-1 Layer I frame and skips several actual MP3 packets.
const frames = (rate: number, count: number) => {
  const index = [11025, 12000, 8000].indexOf(rate);
  const size = Math.floor(72 * 8000 / rate);
  return Array.from({ length: count }, (_, i) => {
    const data = new Uint8Array(size);
    data.set([0xff, 0xe3, 0x10 | (index << 2), 0xc0]);
    data[4] = i;
    return data;
  });
};

const read = async (data: Uint8Array<ArrayBuffer>[]) => {
  const input = new Input({ source: new BlobSource(new Blob(data)), formats: ALL_FORMATS });
  try {
    const track = (await input.getPrimaryAudioTrack())!;
    const packets = [];
    for await (const packet of new EncodedPacketSink(track).packets()) {
      packets.push(packet.data[4]);
    }
    return { packets, rate: track.sampleRate, duration: await input.computeDuration() };
  } finally {
    input[Symbol.dispose]();
  }
};

describe("MP3 frame boundaries", () => {
  it.each([8000, 11025, 12000])("keeps every %i Hz packet after a payload ending in ff", async (rate) => {
    const data = frames(rate, 20);
    data[1][data[1].length - 1] = 0xff;
    const result = await read(data);
    expect(result.packets).toEqual(data.map((_, i) => i));
    expect(result.rate).toBe(rate);
    expect(result.duration).toBeCloseTo(data.length * 576 / rate, 8);
  });

  it("uses the first audio header after a Xing tag ending in ff", async () => {
    const data = frames(12000, 20);
    data[0].set(new TextEncoder().encode("Xing"), 13);
    data[0][data[0].length - 1] = 0xff;
    const result = await read(data);
    expect(result.rate).toBe(12000);
    expect(result.packets).toEqual(data.map((_, i) => i).slice(1));
  });

  it("still recovers after a frame one byte short and ignores a partial last header", async () => {
    const data = frames(12000, 5);
    data[2] = data[2].slice(0, -1);
    data[4] = data[4].slice(0, 3);
    expect((await read(data)).packets).toEqual([0, 1, 2, 3]);
  });
});
