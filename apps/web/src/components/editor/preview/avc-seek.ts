import type { CanvasSink, EncodedPacket, InputVideoTrack, WrappedCanvas } from "mediabunny";

/** A length-prefixed slice with nal_ref_idc == 0 cannot be a reference
 * picture. Keep the requested picture, every reference, any packet with
 * more than one NAL unit, alpha or additional metadata, and every packet
 * whose presentation interval could overlap the target.
 * https://www.rfc-editor.org/rfc/rfc6184#section-5.3 */
export function canSkipAvcPacket(
  packet: Pick<EncodedPacket, "type" | "sequenceNumber" | "timestamp" | "duration" | "data" | "sideData">,
  lastSequenceNumber: number,
  targets: readonly number[],
): boolean {
  if (targets.length !== 1 || packet.type !== "delta" || packet.sideData.alpha ||
      !(packet.sequenceNumber < lastSequenceNumber && packet.duration > 0 &&
        packet.timestamp + packet.duration <= targets[0])) return false;
  const { data } = packet;
  // 0x01 is a non-reference, non-IDR slice. Several slice types, including
  // B slices, may also be reference pictures. Never infer this from type.
  if (data.length < 6 || data[4] !== 0x01) return false;
  return new DataView(data.buffer, data.byteOffset, 4).getUint32(0) === data.length - 4;
}

// Limit this to MP4-style AVC with a single SPS/PPS and four-byte lengths.
// A missing description indicates Annex B. AVC3 may update parameters in-band.
export function supportedAvcConfig(config: Awaited<ReturnType<InputVideoTrack["getDecoderConfig"]>>): boolean {
  const bytes = config?.description;
  if (!bytes || !/^avc1\.(?:4d|64)[0-9a-f]{4}$/i.test(config.codec)) return false;
  const record = ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
  if (record.byteLength < 16 || record[0] !== 1 ||
      record[1] !== parseInt(config.codec.slice(5, 7), 16) ||
      record[4] !== 0xff || record[5] !== 0xe1 || (record[8] & 31) !== 7) return false;
  const spsLength = (record[6] << 8) | record[7];
  const p = 8 + spsLength;
  if (spsLength < 4 || p + 4 > record.byteLength || record[p] !== 1 || (record[p + 3] & 31) !== 8) return false;
  const ppsLength = (record[p + 1] << 8) | record[p + 2];
  return ppsLength >= 2 && p + 3 + ppsLength <= record.byteLength;
}

type ReadFrame = (time: number, stale: () => boolean) => Promise<WrappedCanvas | null>;

/**
 * Only the paused single-frame reader opts into the Mediabunny patch.
 * Other inputs and sequential readers keep every packet. A failed selective
 * read disables the filter on this source and retries the same time once.
 */
export async function pausedFrameReader(track: InputVideoTrack, sink: CanvasSink): Promise<ReadFrame> {
  const full = (time: number) => sink.getCanvas(time);
  if (track.codec !== "avc" || !(track.codedWidth * track.codedHeight >= 3840 * 2160)) return full;
  try {
    if (!supportedAvcConfig(await track.getDecoderConfig()) || await track.canBeTransparent()) return full;
  } catch {
    return full;
  }

  const input = track.input as typeof track.input & { _openreelSkipPacket?: typeof canSkipAvcPacket };
  let enabled = true;
  return async (time, stale) => {
    if (!enabled) return full(time);
    let skipped = false;
    input._openreelSkipPacket = (packet, last, targets) => {
      const omit = canSkipAvcPacket(packet, last, targets);
      if (omit) skipped = true;
      return omit;
    };
    try {
      const frame = await full(time);
      if (!skipped || (frame && frame.timestamp <= time && time < frame.timestamp + frame.duration)) return frame;
    } catch (error) {
      if (!skipped || stale()) throw error;
    } finally {
      delete input._openreelSkipPacket;
    }
    if (stale()) return null;
    enabled = false;
    return full(time);
  };
}
