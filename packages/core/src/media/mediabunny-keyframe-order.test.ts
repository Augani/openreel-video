import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BlobSource, EncodedPacketSink, Input, MP4 } from "mediabunny";

const fixture = path.resolve(__dirname, "../../../../apps/web/e2e/fixtures/real-interview.mp4");

// Samples 4, 5 and 6 in the file appear at 200, 133 and 100 ms on screen.
// Marking sample 4 as a sync point models a non-IDR entry in an open GOP.
function withSyncSamples(...syncSamples: number[]) {
  const data = readFileSync(fixture);
  const stss = data.indexOf("stss");
  expect(stss).toBeGreaterThan(0);
  expect(data.readUInt32BE(stss + 16)).toBe(16);
  syncSamples.forEach((sample, i) => data.writeUInt32BE(sample, stss + 12 + 4 * i));
  return data;
}

function source(data: Uint8Array) {
  return new Input({ formats: [MP4], source: new BlobSource(new Blob([new Uint8Array(data)])) });
}

describe("MP4 keyframe order", () => {
  it("makes progress when verification rejects a sync point in front of a leading picture", async () => {
    const input = source(withSyncSamples(1, 4));
    try {
      const track = (await input.getPrimaryVideoTrack())!;
      const packets = new EncodedPacketSink(track);
      const determine = track.determinePacketType.bind(track);
      // Bound the regression. Rechecking the same packet indefinitely would
      // starve the timer that normally ends a failed test.
      const verified: number[] = [];
      vi.spyOn(track, "determinePacketType").mockImplementation(async (packet) => {
        if (verified.includes(packet.sequenceNumber)) throw new Error("Repeated sync sample");
        verified.push(packet.sequenceNumber);
        return determine(packet);
      });

      expect((await packets.getPacket(0.16))!.sequenceNumber).toBeGreaterThan(3);
      expect((await packets.getKeyPacket(0.21))!.timestamp).toBeCloseTo(0.2);
      expect((await packets.getKeyPacket(0.21, { verifyKeyPackets: true }))!.timestamp).toBe(0);
      expect(verified).toEqual([3, 0]);
      expect((await packets.getKeyPacket(0.16))!.timestamp).toBe(0);
      expect((await packets.getKeyPacket(1.02, { verifyKeyPackets: true }))!.timestamp).toBeCloseTo(1);
      expect(await packets.getKeyPacket(-0.1)).toBeNull();
    } finally {
      input.dispose();
    }
  });

  it("skips multiple later sync points for metadata-only lookups", async () => {
    const input = source(withSyncSamples(1, 4, 5));
    try {
      const packets = new EncodedPacketSink((await input.getPrimaryVideoTrack())!);
      const key = await packets.getKeyPacket(0.11, { metadataOnly: true });
      expect(key?.timestamp).toBe(0);
      expect(key?.sequenceNumber).toBe(0);
    } finally {
      input.dispose();
    }
  });

  it("returns null if no earlier sync sample exists", async () => {
    const data = withSyncSamples(1);
    // The demuxer always treats sample 1 as a sync point. Shift its
    // composition time by 250 ms so the leading pictures precede it.
    const ctts = data.indexOf("ctts");
    expect(ctts).toBeGreaterThan(0);
    expect(data.readUInt32BE(ctts + 12)).toBe(1);
    expect(data.readUInt32BE(ctts + 16)).toBe(1024);
    data.writeUInt32BE(1024 + 15360 / 4, ctts + 16);
    const input = source(data);
    try {
      const packets = new EncodedPacketSink((await input.getPrimaryVideoTrack())!);
      expect(await packets.getKeyPacket(0.16)).toBeNull();
      expect((await packets.getKeyPacket(0.25))?.timestamp).toBeCloseTo(0.25);
    } finally {
      input.dispose();
    }
  });
});
