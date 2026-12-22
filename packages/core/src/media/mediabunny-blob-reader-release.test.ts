import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, InputDisposedError } from "mediabunny";

// Every BlobSource read worker holds a blob.stream() reader. In Chromium each one pins a 2 MiB
// /dev/shm data pipe, so readers that are never cancelled pile up until the renderer runs out of
// file descriptors and the GPU context is lost (black, frozen preview). See patches/mediabunny@1.25.3.patch.
const FIXTURE = path.resolve(__dirname, "../../../../apps/desktop/resources/samples/practice-fractal.mp4");

const originalStream = Blob.prototype.stream;

function trackReaders(): { open: () => number; opened: () => number } {
  let opened = 0;
  let closed = 0;
  Blob.prototype.stream = function stream(this: Blob) {
    const readable = originalStream.call(this);
    const getReader = readable.getReader.bind(readable);
    (readable as { getReader: () => ReadableStreamDefaultReader<Uint8Array> }).getReader = () => {
      const reader = getReader();
      opened++;
      let finished = false;
      const finish = () => {
        if (!finished) {
          finished = true;
          closed++;
        }
      };
      const read = reader.read.bind(reader);
      reader.read = async () => {
        const result = await read();
        if (result.done) finish();
        return result;
      };
      const cancel = reader.cancel.bind(reader);
      reader.cancel = async (reason?: unknown) => {
        finish();
        return cancel(reason);
      };
      return reader;
    };
    return readable;
  };
  return { open: () => opened - closed, opened: () => opened };
}

describe("mediabunny BlobSource reader release", () => {
  afterEach(() => {
    Blob.prototype.stream = originalStream;
  });

  it("rejects an in-flight read on disposal even when the stream never supplies bytes", async () => {
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    let cancels = 0;
    Blob.prototype.stream = () => new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull() { started(); },
      cancel() { cancels++; },
    });

    const source = new BlobSource(new Blob([new Uint8Array(256 * 1024)]));
    const input = new Input({ source, formats: ALL_FORMATS });
    const track = input.getPrimaryVideoTrack();
    await reading;
    input.dispose();
    input.dispose();

    await expect(track).rejects.toBeInstanceOf(InputDisposedError);
    expect(cancels).toBe(1);
  });

  it("cancels every blob stream reader once seeking abandons it or the input is disposed", async () => {
    const readers = trackReaders();
    const blob = new Blob([readFileSync(FIXTURE)], { type: "video/mp4" });

    for (let round = 0; round < 3; round++) {
      const input = new Input({ source: new BlobSource(blob, { maxCacheSize: 0 }), formats: ALL_FORMATS });
      try {
        const track = await input.getPrimaryVideoTrack();
        expect(track).toBeTruthy();
        const duration = await track!.computeDuration();
        const sink = new EncodedPacketSink(track!);
        for (const fraction of [0.9, 0.1, 0.6, 0.3, 0.8, 0]) {
          let packet = await sink.getKeyPacket(duration * fraction);
          for (let step = 0; step < 5 && packet; step++) packet = await sink.getNextPacket(packet);
          // BlobSource permits four workers. Eviction must close abandoned
          // streams during editing, even before the input is disposed.
          expect(readers.open()).toBeLessThanOrEqual(4);
        }
      } finally {
        input.dispose();
      }
      expect(readers.open()).toBe(0);
    }

    expect(readers.opened()).toBeGreaterThan(4);
  });
});
