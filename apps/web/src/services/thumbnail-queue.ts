// Recovery posters and interpreted filmstrips share the same two video
// decoders, even when the project contains both kinds of footage.
export const THUMBNAIL_CONCURRENCY = 2;
export const THUMBNAIL_BATCH_MS = 150;
let available = THUMBNAIL_CONCURRENCY;
const waiting: (() => void)[] = [];

interface ThumbnailWork<T> {
  cancelled(): boolean;
  busy?(): boolean;
  /** Release the slot once the video is detached, or let the queue
   * release it on return. Return true for a new result to publish. */
  decode(source: T, releaseDecoder: () => void): Promise<boolean>;
  /** Let the next source start while the browser finishes a captured JPEG. */
  overlapEncoding?: boolean;
  publish(): void;
}

/** Batch editor updates, including when one of the remaining videos stalls. */
export async function runThumbnailQueue<T>(sources: readonly T[], work: ThumbnailWork<T>): Promise<void> {
  let next = 0;
  let hasResult = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Publish the first result promptly, then batch the rest.
  let lastUpdate = -Infinity;
  const flush = () => {
    if (work.cancelled()) return;
    if (work.busy?.()) {
      timer = setTimeout(flush, THUMBNAIL_BATCH_MS);
      return;
    }
    timer = undefined;
    lastUpdate = performance.now();
    work.publish();
  };

  const worker = async () => {
    while (next < sources.length && !work.cancelled()) {
      const source = sources[next++];
      if (available) available--;
      else await new Promise<void>(resolve => waiting.push(resolve));
      let released = false;
      const releaseDecoder = () => {
        if (released) return;
        released = true;
        const resume = waiting.shift();
        if (resume) resume();
        else available++;
      };
      try {
        while (!work.cancelled() && work.busy?.()) {
          await new Promise(resolve => setTimeout(resolve, THUMBNAIL_BATCH_MS));
        }
        if (work.cancelled()) return;
        // Give the program monitor time to draw the opening frame. Start
        // overlapping seeks with JPEG encoding after the first result.
        if (await work.decode(source, hasResult ? releaseDecoder : () => {})) {
          hasResult = true;
          timer ??= setTimeout(flush, Math.max(0, THUMBNAIL_BATCH_MS - (performance.now() - lastUpdate)));
        }
      } finally {
        releaseDecoder();
      }
    }
  };

  // Bound pending encodes too. A stalled toBlob callback must never let
  // an entire bin of canvases accumulate behind the two shared decoders.
  const limit = THUMBNAIL_CONCURRENCY * (work.overlapEncoding ? 2 : 1);
  try {
    await Promise.all(Array.from({ length: Math.min(limit, sources.length) }, worker));
    while (timer !== undefined && !work.cancelled() && work.busy?.()) {
      await new Promise(resolve => setTimeout(resolve, THUMBNAIL_BATCH_MS));
    }
  } finally {
    clearTimeout(timer);
  }
  if (timer !== undefined && !work.cancelled()) work.publish();
}
