import type { MasterTimelineClock } from "@openreel/core";

type Video = Pick<HTMLVideoElement, "muted" | "paused" | "ended" | "currentTime" | "seeking">;
type Clock = Pick<MasterTimelineClock, "seekRevision" | "loopIteration" | "rate">;

/**
 * A seek in a long GOP can take longer than the drift that triggered it. Seeking
 * again on every completion keeps the decoder busy without showing new frames.
 * Let the muted preview catch up while the timeline and audio run at normal speed.
 */
export class NativeVideoSync {
  private video?: Video;
  private clipId = "";
  private offset = 0;
  private seek = 0;
  private loop = 0;
  private correction: "none" | "coarse" | "fine" = "none";
  private lastHardSeek = -Infinity;

  reset(): null {
    this.video = undefined;
    this.correction = "none";
    this.lastHardSeek = -Infinity;
    return null;
  }

  /** A null result leaves alignment to the normal seek path. Times are in seconds. */
  rateFor(video: Video, clipId: string, sourceTime: number, timelineTime: number, clock: Clock): number | null {
    if (!video.muted || video.paused || video.ended || clock.rate !== 1) return this.reset();

    const drift = sourceTime - video.currentTime;
    if (!Number.isFinite(drift)) return this.reset();
    const distance = Math.abs(drift);
    const offset = sourceTime - timelineTime;
    const loop = clock.loopIteration;
    if (video !== this.video || clipId !== this.clipId || this.seek !== clock.seekRevision ||
        this.loop !== loop || Math.abs(offset - this.offset) > 0.0001) {
      this.reset();
      this.video = video;
      this.clipId = clipId;
      this.offset = offset;
      this.seek = clock.seekRevision;
      this.loop = loop;
      if (distance > 0.1 || video.seeking) {
        this.lastHardSeek = timelineTime;
        this.correction = "coarse";
      }
      return null;
    }

    const sinceSeek = timelineTime - this.lastHardSeek;
    // A single seek restores sync fastest when decoding is cheap. If it
    // lands late, keep playing instead of reopening the same long GOP.
    // Allow another attempt after a prolonged stall.
    if ((this.correction === "none" && distance > 0.1 && sinceSeek >= 1.5) ||
        (distance > 0.75 && sinceSeek >= 4)) {
      this.lastHardSeek = timelineTime;
      this.correction = "coarse";
      return null;
    }
    if (video.seeking) return 1;

    // Ignore normal jitter. Once correcting, return to normal within a frame.
    if (distance <= (this.correction === "none" ? 0.1 : 0.03)) {
      this.correction = "none";
      return 1;
    }
    // A small dead band avoids toggling the rate when successive reads
    // straddle the same frame boundary.
    const threshold = this.correction === "coarse" ? 0.08 : 0.12;
    this.correction = distance > threshold ? "coarse" : "fine";
    return 1 + Math.sign(drift) * (this.correction === "coarse" ? 0.25 : 0.1);
  }
}
