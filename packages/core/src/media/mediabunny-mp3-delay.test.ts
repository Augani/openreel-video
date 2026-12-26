import { describe, expect, it } from "vitest";
import { ALL_FORMATS, AudioSample, AudioSampleSink, BlobSource, CustomAudioDecoder, EncodedPacketSink, Input, registerDecoder, type EncodedPacket } from "mediabunny";

// MP3 encoders put silence in front of the sound and write its length in the LAME tag. Reading the
// first frame as 0 plays the whole song late by that much. See patches/mediabunny@1.25.3.patch.
const SAMPLE_RATE = 44100;
const SAMPLES_PER_FRAME = 1152;
const DECODER_DELAY = 529;
const FRAME_BYTES = 417;
const XING_OFFSET = 21;
const ALL_XING_FIELDS = 0b1111;
const XING_FIELDS_BYTES = 4 + 4 + 100 + 4;

const frame = () => {
  const bytes = new Uint8Array(FRAME_BYTES);
  bytes.set([0xff, 0xfb, 0x90, 0xc4]);
  return bytes;
};

const infoFrame = (encoder: string, delay: number) => {
  const bytes = frame();
  const text = new TextEncoder();
  bytes.set(text.encode("Info"), XING_OFFSET);
  bytes[XING_OFFSET + 7] = ALL_XING_FIELDS;
  const tag = XING_OFFSET + 8 + XING_FIELDS_BYTES;
  bytes.set(text.encode(encoder), tag);
  bytes[tag + 21] = delay >> 4;
  bytes[tag + 22] = (delay & 0xf) << 4;
  return bytes;
};

const read = async (...frames: Uint8Array<ArrayBuffer>[]) => {
  const input = new Input({ source: new BlobSource(new Blob(frames)), formats: ALL_FORMATS });
  try {
    const track = (await input.getPrimaryAudioTrack())!;
    const timestamps: number[] = [];
    for await (const packet of new EncodedPacketSink(track).packets()) timestamps.push(packet.timestamp);
    return { first: await track.getFirstTimestamp(), duration: await track.computeDuration(), timestamps };
  } finally {
    input[Symbol.dispose]();
  }
};

const decoded: number[] = [];

class RecordingDecoder extends CustomAudioDecoder {
  static supports = (codec: string) => codec === "mp3";
  init() {}
  decode(packet: EncodedPacket) {
    decoded.push(packet.sequenceNumber);
    const data = new Float32Array(SAMPLES_PER_FRAME);
    this.onSample(new AudioSample({ data, format: "f32-planar", numberOfChannels: 1, sampleRate: SAMPLE_RATE, timestamp: packet.timestamp }));
  }
  flush() {}
  close() {}
}

registerDecoder(RecordingDecoder);

describe("mediabunny MP3 encoder delay", () => {
  it.each(["LAME", "Lavf", "Lavc"])("starts the sound of an MP3 tagged by %s at 0", async (encoder) => {
    const delay = 576;
    const { first, duration, timestamps } = await read(infoFrame(encoder, delay), frame(), frame(), frame());
    const silence = delay + DECODER_DELAY;
    expect(timestamps[0] * SAMPLE_RATE).toBeCloseTo(-silence);
    expect(timestamps[1] * SAMPLE_RATE).toBeCloseTo(SAMPLES_PER_FRAME - silence);
    expect(first).toBe(timestamps[0]);
    expect(duration * SAMPLE_RATE).toBeCloseTo(3 * SAMPLES_PER_FRAME - silence);
  });

  it("decodes the frames an MP3 frame may borrow from, and hands out only the requested range", async () => {
    const delay = SAMPLES_PER_FRAME;
    const frames = [infoFrame("LAME", delay), ...Array.from({ length: 60 }, frame)];
    const input = new Input({ source: new BlobSource(new Blob(frames)), formats: ALL_FORMATS });
    const sink = new AudioSampleSink((await input.getPrimaryAudioTrack())!);
    const firstOf = async (start: number) => {
      decoded.length = 0;
      let first: number | null = null;
      for await (const sample of sink.samples(start)) {
        first ??= sample.timestamp;
        sample.close();
      }
      return { first: first!, firstDecoded: decoded[0] };
    };
    const beginning = await firstOf(0);
    expect(beginning.firstDecoded).toBe(0);
    const start = 1;
    const middle = await firstOf(start);
    const frameSeconds = SAMPLES_PER_FRAME / SAMPLE_RATE;
    expect(middle.first).toBeLessThanOrEqual(start);
    expect(middle.first).toBeGreaterThan(start - frameSeconds);
    const requested = Math.floor((start * SAMPLE_RATE + delay + DECODER_DELAY) / SAMPLES_PER_FRAME);
    expect(middle.firstDecoded).toBeLessThan(requested);
    input[Symbol.dispose]();
  });

  it("reads the delay from the first tag only", async () => {
    const { timestamps } = await read(infoFrame("LAME", 576), infoFrame("LAME", 1000), frame());
    expect(timestamps[0] * SAMPLE_RATE).toBeCloseTo(-(576 + DECODER_DELAY));
  });

  it("leaves an MP3 that doesn't say its delay as it was", async () => {
    for (const frames of [[frame(), frame()], [infoFrame("\0\0\0\0", 0), frame(), frame()]]) {
      const { first, timestamps } = await read(...frames);
      expect(first).toBe(0);
      expect(timestamps[0]).toBe(0);
    }
  });
});
