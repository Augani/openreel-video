// Recovery posters and interpreted filmstrips share the same two video
// decoders, even when the project contains both kinds of footage.
export const THUMBNAIL_CONCURRENCY = 2;
const BATCH_MS = 150;
let available = THUMBNAIL_CONCURRENCY;
const waiting: (() => void)[] = [];

interface ThumbnailWork<T> {
  cancelled(): boolean;
  busy?(): boolean;
  /** Return true when there is a new result to publish. */
  decode(source: T): Promise<boolean>;
  publish(): void;
  showFirstImmediately?: boolean;
}

/** Batch editor updates, including when one of the remaining videos stalls. */
export async function runThumbnailQueue<T>(sources: readonly T[], work: ThumbnailWork<T>): Promise<void> {
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastUpdate = work.showFirstImmediately ? -Infinity : performance.now();
  const flush = () => {
    if (work.cancelled()) return;
    if (work.busy?.()) {
      timer = setTimeout(flush, BATCH_MS);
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
      try {
        while (!work.cancelled() && work.busy?.()) {
          await new Promise(resolve => setTimeout(resolve, BATCH_MS));
        }
        if (work.cancelled()) return;
        if (await work.decode(source)) {
          timer ??= setTimeout(flush, Math.max(0, BATCH_MS - (performance.now() - lastUpdate)));
        }
      } finally {
        const resume = waiting.shift();
        if (resume) resume();
        else available++;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(THUMBNAIL_CONCURRENCY, sources.length) }, worker));
    while (timer !== undefined && !work.cancelled() && work.busy?.()) {
      await new Promise(resolve => setTimeout(resolve, BATCH_MS));
    }
  } finally {
    clearTimeout(timer);
  }
  if (timer !== undefined && !work.cancelled()) work.publish();
}
