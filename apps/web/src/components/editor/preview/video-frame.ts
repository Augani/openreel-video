import { ScrubFrameCache, blobIdentity } from "./scrub-frame-cache";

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
    if (track && await track.canDecode()) return { blob, sink: new CanvasSink(track), close };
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
  private generation = 0;

  clear(): void {
    this.generation++;
    this.idle?.close();
    this.idle = null;
  }

  async decode(blob: Blob, time: number, isStale: () => boolean): Promise<ImageBitmap | null> {
    const generation = ++this.generation;
    let source = this.idle;
    this.idle = null;
    if (source?.blob !== blob) {
      source?.close();
      source = await openVideoSource(blob);
    }
    if (!source) return null;
    try {
      if (isStale() || generation !== this.generation) return null;
      const wrapped = await source.sink.getCanvas(Math.max(0, time));
      if (!wrapped || isStale() || generation !== this.generation) return null;
      const frame = await createImageBitmap(wrapped.canvas);
      if (generation === this.generation && !isStale()) {
        this.idle = source;
        source = null;
      }
      return frame;
    } finally {
      source?.close();
    }
  }
}

/** One-shot fallback for native video elements that cannot present a drawable frame. */
export async function decodeFrameWithWebCodecs(
  blob: Blob,
  timeSeconds: number,
): Promise<ImageBitmap | null> {
  const source = new PausedVideoSource();
  try {
    return await source.decode(blob, timeSeconds, () => false);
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
): Promise<ImageBitmap | null> {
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
  if (isStale()) return null;
  const frame = await source.decode(blob, time, isStale);
  if (!frame || isStale() || ScrubFrameCache.byteSize(frame) > cache.maxBytes / 2) return frame;
  // The compositor closes its own bitmap. Give the cache an independent
  // handle and drop it if the request was superseded during the copy.
  try {
    const copy = await createImageBitmap(frame);
    if (isStale()) copy.close();
    else cache.set(key, copy);
  } catch {
    // A copy failure must not prevent the original frame from being shown.
  }
  return frame;
}
