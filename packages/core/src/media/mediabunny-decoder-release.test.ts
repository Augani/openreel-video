import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_FORMATS, BlobSource, Input, InputDisposedError, VideoSampleSink } from "mediabunny";

// Exercise the real MP4 demuxer and timestamp iterator. Substitute WebCodecs
// only so a decode can be kept busy until the editor moves the playhead.
const file = path.resolve(__dirname, "../../../../apps/desktop/resources/samples/practice-fractal.mp4");
const source = new Blob([readFileSync(file)], { type: "video/mp4" });
const inputs: Input[] = [];
const close = vi.fn();
const flush = vi.fn();
const decode = vi.fn();
let queued = 0;
let failCodec: (error: DOMException) => void;

async function open() {
  const input = new Input({ source: new BlobSource(source), formats: ALL_FORMATS });
  inputs.push(input);
  const track = await input.getPrimaryVideoTrack();
  return { input, sink: new VideoSampleSink(track!) };
}

beforeEach(() => {
  queued = 0;
  close.mockReset();
  decode.mockReset();
  flush.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("EncodedVideoChunk", class {});
  vi.stubGlobal("VideoDecoder", class {
    static async isConfigSupported() { return { supported: true }; }
    constructor(init: { error: typeof failCodec }) { failCodec = init.error; }
    get decodeQueueSize() { return queued; }
    configure() {}
    close = close;
    flush = flush;
    decode = decode;
  });
});
afterEach(() => {
  for (const input of inputs.splice(0)) input.dispose();
  vi.unstubAllGlobals();
});

describe("Mediabunny timestamp decoder lifetime", () => {
  it("confines the paused frame filter to its own input and keeps the key and target", async () => {
    const control = await open();
    const selected = await open();
    const skip = vi.fn((packet: { sequenceNumber: number }, last: number, targets: number[]) =>
      targets.length === 1 && packet.sequenceNumber < last,
    );
    Object.assign(selected.input, { _openreelSkipPacket: skip });
    await control.sink.getSample(0.75);
    const all = decode.mock.calls.length;
    expect(all).toBeGreaterThan(2);
    expect(skip).not.toHaveBeenCalled();
    decode.mockClear();
    await selected.sink.getSample(0.75);
    expect(skip).toHaveBeenCalledTimes(all - 1);
    expect(decode).toHaveBeenCalledTimes(2);
    decode.mockClear();
    await control.sink.getSample(0.75);
    expect(decode).toHaveBeenCalledTimes(all);
    expect(skip).toHaveBeenCalledTimes(all - 1);
  });

  it("stops every pending decoder for the disposed input even while a flush is blocked", async () => {
    const a = await open();
    const b = await open();
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    flush.mockReturnValue(blocked);
    const stopped = Promise.allSettled([a.sink.getSample(0.2), a.sink.getSample(0.4)]);
    const kept = Promise.allSettled([b.sink.getSample(0.2)]);
    try {
      await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(3));
      a.input.dispose();
      a.input.dispose();
      expect(close).toHaveBeenCalledTimes(2);
      for (const result of await stopped) {
        expect(result.status).toBe("rejected");
        if (result.status === "rejected") expect(result.reason).toBeInstanceOf(InputDisposedError);
      }
    } finally {
      finish();
    }
    await expect(kept).resolves.toEqual([{ status: "fulfilled", value: null }]);
    b.input.dispose();
    expect(close).toHaveBeenCalledTimes(3);
  });

  it("cancels during backpressure without queuing another packet or flushing a closed codec", async () => {
    const { input, sink } = await open();
    queued = 100;
    const pending = sink.getSample(0.75);
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    input.dispose();
    await expect(pending).rejects.toBeInstanceOf(InputDisposedError);
    expect(close).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(flush).not.toHaveBeenCalled();
  });

  it("releases the blocked iterator on an asynchronous codec error", async () => {
    const { input, sink } = await open();
    queued = 100;
    const pending = sink.getSample(0.75);
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    failCodec(new DOMException("bad frame", "EncodingError"));
    await expect(pending).rejects.toThrow("bad frame");
    expect(close).toHaveBeenCalledOnce();
    input.dispose();
    expect(close).toHaveBeenCalledOnce();
    expect(flush).not.toHaveBeenCalled();
  });

  it("closes an iterator returned early while keeping the input available", async () => {
    const { input, sink } = await open();
    queued = 100;
    const iterator = sink.samplesAtTimestamps([0.75, 1]);
    const pending = iterator.next();
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    await iterator.return();
    await expect(pending).resolves.toMatchObject({ done: true });
    expect(close).toHaveBeenCalledOnce();
    queued = 0;
    await expect(sink.getSample(0.2)).resolves.toBeNull();
    input.dispose();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("closes a decoder even if a packet fails before flush and preserves the error", async () => {
    const { input, sink } = await open();
    decode.mockImplementationOnce(() => { throw new Error("decode failed"); });
    await expect(sink.getSample(0.3)).rejects.toThrow("decode failed");
    expect(close).toHaveBeenCalledOnce();
    input.dispose();
    expect(close).toHaveBeenCalledOnce();
  });

  it("releases completed decoders once while retaining the parsed source for later seeks", async () => {
    const { input, sink } = await open();
    await expect(sink.getSample(0.2)).resolves.toBeNull();
    await expect(sink.getSample(0.5)).resolves.toBeNull();
    expect(close).toHaveBeenCalledTimes(2);
    input.dispose();
    expect(close).toHaveBeenCalledTimes(2);
  });
});
