import { ScrubFrameCache, blobIdentity } from "./scrub-frame-cache";
import { pausedFrameReader } from "@openreel/core/media/avc-seek";

/** HTMLMediaElement.HAVE_CURRENT_DATA: the current frame is decoded and drawable. */
const HAVE_CURRENT_DATA = 2;

/** How long to wait for a just-seeked element to present a drawable frame. */
export const FRAME_READY_TIMEOUT_MS = 1000;

/** Capture attempts before giving up (the first plus retries after the frame is ready). */
export const CAPTURE_ATTEMPTS = 3;

const isNotUsable = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "InvalidStateError";

/**
 * Resolves once the element has a drawable current frame, or after the
 * timeout. A seek can resolve (`seeked`) before the decoder has presented the
 * frame on slow or software decoders, and `createImageBitmap` then throws
 * InvalidStateError ("The image source is not usable").
 */
export function waitForDrawableFrame(
  video: HTMLVideoElement,
  timeoutMs: number = FRAME_READY_TIMEOUT_MS,
): Promise<void> {
  if (video.readyState >= HAVE_CURRENT_DATA) return Promise.resolve();
  return new Promise((resolve) => {
    const events = ["loadeddata", "canplay", "seeked"] as const;
    const ready = () => { if (video.readyState >= HAVE_CURRENT_DATA) done(); };
    const done = () => {
      clearTimeout(timer);
      for (const name of events) video.removeEventListener(name, ready);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    for (const name of events) video.addEventListener(name, ready);
  });
}

/**
 * Capture only the decoded video pixels for preview compositing.
 *
 * The caller owns project background and layer ordering. Expanding a paused
 * video frame to the project canvas here would add opaque letterbox padding
 * that can cover lower tracks and would make paused rendering diverge from
 * native playback.
 *
 * A frame that is not drawable yet is waited for and the capture retried, so a
 * slow decoder does not turn into "Preview unavailable". Other errors, and a
 * frame that never becomes drawable, are rethrown for the caller's fallback.
 */
export async function captureNativeVideoFrame(
  video: HTMLVideoElement,
): Promise<ImageBitmap> {
  for (let attempt = 1; ; attempt++) {
    if (video.readyState < HAVE_CURRENT_DATA) await waitForDrawableFrame(video);
    try {
      return await createImageBitmap(video);
    } catch (error) {
      if (!isNotUsable(error) || attempt >= CAPTURE_ATTEMPTS) throw error;
      // Chromium can already report HAVE_CURRENT_DATA while its player still has
      // no drawable frame. Yield to presentation before trying the same element.
      await new Promise<void>((resolve) => setTimeout(resolve, 32));
    }
  }
}

async function openVideoSource(blob: Blob) {
  const { Input, ALL_FORMATS, BlobSource, CanvasSink } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const close = () => input[Symbol.dispose]?.();
  try {
    const track = await input.getPrimaryVideoTrack();
    if (track && await track.canDecode()) {
      // The caller finishes copying the canvas to a bitmap before returning
      // this sink to the idle slot. An overlapping seek gets its own sink.
      // Retain at most one HD surface, never a 4K or 8K camera frame.
      const pixels = track.displayWidth * track.displayHeight;
      const reuse = pixels > 0 && pixels <= 1920 * 1080;
      const sink = new CanvasSink(track, { poolSize: reuse ? 1 : 0 });
      const read = await pausedFrameReader(track, sink);
      return { blob, track, read, close, canvasBytes: reuse ? pixels * 4 : 0 };
    }
  } catch (error) {
    close();
    throw error;
  }
  close();
  return null;
}

/** Keep one parsed track between paused seeks. Never share an in-flight sink. */
export class PausedVideoSource {
  private idle: Awaited<ReturnType<typeof openVideoSource>> = null;
  private active: Awaited<ReturnType<typeof openVideoSource>> = null;
  private readonly prefixEnds = new WeakMap<Blob, number>();
  private generation = 0;

  get idleCanvasBytes(): number {
    return this.idle?.canvasBytes ?? 0;
  }

  /** Disposing the input stops packet reads and the decoder inside getCanvas.
   * Ignoring its eventual result alone leaves every previous 4K seek running. */
  private cancelActive(): void {
    const source = this.active;
    this.active = null;
    source?.close();
  }

  clear(): void {
    this.generation++;
    this.cancelActive();
    this.idle?.close();
    this.idle = null;
  }

  async decode(
    blob: Blob, time: number, isStale: () => boolean, signal?: AbortSignal, partialFor?: Blob,
  ): Promise<ImageBitmap | null> {
    if (signal?.aborted || isStale()) return null;
    const generation = ++this.generation;
    this.cancelActive();
    const stale = () => generation !== this.generation || signal?.aborted || isStale();
    // An immutable snapshot cannot grow. Far cuts should reuse the original
    // track until a new fragment arrives, without parsing either file again.
    const knownEnd = partialFor && this.prefixEnds.get(blob);
    if (knownEnd !== undefined && time >= knownEnd) return null;
    const keepOriginal = partialFor && this.idle?.blob === partialFor;
    let source = keepOriginal ? null : this.idle;
    if (!keepOriginal) this.idle = null;
    if (source?.blob !== blob) {
      source?.close();
      source = await openVideoSource(blob);
    }
    if (!source) return null;
    if (stale()) { source.close(); return null; }
    this.active = source;
    const abort = () => {
      if (this.active === source) this.cancelActive();
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      // getCanvas normally clamps at the end. For an in-progress proxy that
      // would turn the last frame encoded so far into a false successful seek.
      if (partialFor && knownEnd === undefined) {
        const end = await source.track.computeDuration();
        if (stale() || !Number.isFinite(end)) return null;
        this.prefixEnds.set(blob, end);
        if (time >= end) return null;
      }
      const wrapped = await source.read(Math.max(0, time), stale);
      if (!wrapped || stale()) return null;
      if (partialFor && !(wrapped.timestamp <= time && time < wrapped.timestamp + wrapped.duration)) return null;
      const frame = await createImageBitmap(wrapped.canvas);
      if (stale()) { frame.close(); return null; }
      if (!partialFor) {
        this.active = null;
        this.idle = source;
      }
      return frame;
    } catch (error) {
      // Mediabunny rejects outstanding reads when its input is disposed.
      if (stale()) return null;
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      if (this.active === source) this.cancelActive();
    }
  }
}

/** One-shot fallback for native video elements that cannot present a drawable frame. */
export async function decodeFrameWithWebCodecs(
  blob: Blob,
  timeSeconds: number,
  signal?: AbortSignal,
): Promise<ImageBitmap | null> {
  const source = new PausedVideoSource();
  try {
    return await source.decode(blob, timeSeconds, () => false, signal);
  } finally {
    source.clear();
  }
}

/**
 * A settled seek must use full-resolution, uncomposited pixels. Never round
 * these timestamps to a nominal frame rate (variable-rate video), or share
 * entries with the reduced-size native frames used during a drag.
 */
export async function decodeSettledFrame(
  blob: Blob,
  timeSeconds: number,
  cache: ScrubFrameCache,
  source: PausedVideoSource,
  isStale: () => boolean,
  signal?: AbortSignal,
  pending?: { blob: Blob; current: () => boolean; onUsed: () => void },
): Promise<ImageBitmap | null> {
  if (signal?.aborted || isStale()) return null;
  const time = Math.max(0, timeSeconds);
  const key = `exact:${blobIdentity(blob)}:${time}`;
  const hit = cache.get(key);
  if (hit) {
    try {
      return await createImageBitmap(hit);
    } catch {
      // An evicted or lost bitmap is recoverable from the source.
    }
  }
  if (pending?.current()) {
    const early = await source.decode(pending.blob, time, () => isStale() || !pending.current(), signal, blob)
      .catch(() => null);
    if (early && !isStale() && !signal?.aborted && pending.current()) {
      // Never insert lower-resolution pixels under the original's cache key.
      pending.onUsed();
      return early;
    }
    early?.close();
    if (isStale() || signal?.aborted) return null;
  }
  const frame = await source.decode(blob, time, isStale, signal);
  if (!frame || signal?.aborted || isStale() || ScrubFrameCache.byteSize(frame) > cache.maxBytes / 2) return frame;
  // The compositor closes its own bitmap. Give the cache an independent
  // handle and drop it if the request was superseded during the copy.
  try {
    const copy = await createImageBitmap(frame);
    if (signal?.aborted || isStale()) copy.close();
    else cache.set(key, copy);
  } catch {
    // A copy failure must not prevent the original frame from being shown.
  }
  return frame;
}
