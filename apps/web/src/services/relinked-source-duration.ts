import type { MediaItem, MediaTrackInfo } from "@openreel/core";

/**
 * Old MP3 imports counted the encoder's leading silence in the editable span.
 * Keep that span on a matching relink so existing cuts, including locked ones,
 * still fit. This does not move the decoded audio or change the clip timings.
 */
export function relinkedSourceDuration(previous: MediaItem, decoded: MediaTrackInfo): number {
  const old = previous.metadata;
  const { duration, mp3PrerollSeconds = 0, sampleRate } = decoded;
  if (!(mp3PrerollSeconds > 0 && duration > 0 && old.duration > duration)) return duration || 0;

  const matchingStream =
    previous.type === "audio" && old.codec === "mp3" && decoded.codec === "mp3" &&
    decoded.hasAudio && !decoded.hasVideo &&
    decoded.fileSize > 0 && decoded.fileSize === old.fileSize &&
    sampleRate > 0 && sampleRate === old.sampleRate && decoded.channels === old.channels;
  // Allow rounding in saved seconds, never a full sample of unrelated trimming.
  const differenceInSamples = Math.abs(old.duration - duration - mp3PrerollSeconds) * sampleRate;
  return matchingStream && differenceInSamples < 0.5 ? old.duration : duration;
}
