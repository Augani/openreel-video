import type { CanvasSink, EncodedPacket, InputVideoTrack, WrappedCanvas } from "mediabunny";

type AvcPacket = Pick<EncodedPacket, "type" | "sequenceNumber" | "timestamp" | "duration" | "data" | "sideData">;

/** A length-prefixed slice with nal_ref_idc == 0 cannot be a reference
 * picture. Keep the requested picture, every reference, any packet with
 * more than one NAL unit, alpha or additional metadata, and every packet
 * whose presentation interval could overlap the target.
 * https://www.rfc-editor.org/rfc/rfc6184#section-5.3 */
function disposableBefore(packet: AvcPacket, lastSequenceNumber: number, target: number): boolean {
  if (packet.type !== "delta" || packet.sideData.alpha ||
      !(packet.sequenceNumber < lastSequenceNumber && packet.duration > 0 &&
        packet.timestamp + packet.duration <= target)) return false;
  const { data } = packet;
  // 0x01 is a non-reference, non-IDR slice. Several slice types, including
  // B slices, may also be reference pictures. Never infer this from type.
  if (data.length < 6 || data[4] !== 0x01) return false;
  return new DataView(data.buffer, data.byteOffset, 4).getUint32(0) === data.length - 4;
}

export function canSkipAvcPacket(packet: AvcPacket, last: number, targets: readonly number[]): boolean {
  return targets.length === 1 && disposableBefore(packet, last, targets[0]);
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

type SamplingInput = InputVideoTrack["input"] & { _openreelSkipPacket?: typeof canSkipAvcPacket };

async function canSample(track: InputVideoTrack) {
  if (track.codec !== "avc") return false;
  try {
    return supportedAvcConfig(await track.getDecoderConfig()) && !(await track.canBeTransparent());
  } catch {
    return false;
  }
}

/** A background filmstrip owns a private input. The sink groups several
 * targets into one decode and removes timestamps as frames are delivered. */
export async function filterAvcFilmstrip(track: InputVideoTrack) {
  if (!(await canSample(track))) return;
  const input = track.input as SamplingInput;
  if (input._openreelSkipPacket) return;
  const required = new Set<number>();
  input._openreelSkipPacket = (packet, last, targets) => {
    if (!targets.length || !disposableBefore(packet, last, targets[targets.length - 1])) return false;
    // A B picture can be presented before a later reference even though
    // that reference appears earlier in decode order. Check every target.
    const end = packet.timestamp + packet.duration;
    for (const time of targets) {
      if (!Number.isFinite(time) || (packet.timestamp <= time && time < end)) return false;
    }
    for (const time of targets) required.add(time);
    return true;
  };
  return {
    get skipped() { return required.size > 0; },
    complete(frames: readonly { timestamp: number }[]) {
      for (let i = 0; i < frames.length; i++) {
        if (!Number.isFinite(frames[i].timestamp) || (i > 0 && frames[i].timestamp < frames[i - 1].timestamp)) {
          return false;
        }
      }
      // WebCodecs timestamps have microsecond precision.
      for (const time of required) {
        if (!frames.some(frame => Math.abs(frame.timestamp - time) <= 1e-6)) return false;
      }
      return true;
    },
    dispose() { delete input._openreelSkipPacket; },
  };
}

type ReadFrame = (time: number, stale: () => boolean) => Promise<WrappedCanvas | null>;

/**
 * The paused reader only filters a single UHD picture at a time. A failed selective
 * read disables the filter on this source and retries the same time once.
 */
export async function pausedFrameReader(track: InputVideoTrack, sink: CanvasSink): Promise<ReadFrame> {
  const full = (time: number) => sink.getCanvas(time);
  if (!(track.codedWidth * track.codedHeight >= 3840 * 2160) || !(await canSample(track))) return full;

  const input = track.input as SamplingInput;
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
