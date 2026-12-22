import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BlobSource, EncodedPacketSink, Input, MP4 } from "mediabunny";

describe("Mediabunny MP4 keyframe order", () => {
  it("moves backwards past an open GOP sync sample even when earlier pictures follow in decode order", async () => {
    // Model a non-IDR sync point using the bundled 30 fps MP4. Sample 4
    // is displayed at 200 ms. Samples 5–7 follow it in the file, but are
    // displayed earlier. Change only the second entry in the sync table.
    const data = readFileSync(path.resolve(__dirname, "../../../../apps/web/e2e/fixtures/real-interview.mp4"));
    const stss = data.indexOf("stss");
    expect(stss).toBeGreaterThan(0);
    expect(data.readUInt32BE(stss + 16)).toBe(16);
    data.writeUInt32BE(4, stss + 16);

    const input = new Input({ formats: [MP4], source: new BlobSource(new Blob([new Uint8Array(data)])) });
    try {
      const track = (await input.getPrimaryVideoTrack())!;
      const packets = new EncodedPacketSink(track);
      const determine = track.determinePacketType.bind(track);
      // Fail promptly on a regression instead of blocking the test worker
      // with a chain of microtasks that keeps checking the same packet.
      let attempts = 0;
      vi.spyOn(track, "determinePacketType").mockImplementation(async packet => {
        if (++attempts > 6) throw new Error("Keyframe lookup made no progress");
        return determine(packet);
      });
      expect((await packets.getPacket(0.16))!.sequenceNumber).toBeGreaterThan(3);
      expect((await packets.getKeyPacket(0.16))!.timestamp).toBe(0);
      expect((await packets.getKeyPacket(0.21))!.timestamp).toBeCloseTo(0.2);
      const verify = { verifyKeyPackets: true };
      expect((await packets.getKeyPacket(0.21, verify))!.timestamp).toBe(0);
      expect((await packets.getKeyPacket(0.16, verify))!.timestamp).toBe(0);
      expect((await packets.getKeyPacket(1.02, verify))!.timestamp).toBeCloseTo(1);
      expect(await packets.getKeyPacket(-0.1, verify)).toBeNull();
    } finally {
      input.dispose();
    }
  });
});
