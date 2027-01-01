import type { MediaItem, Project } from "@openreel/core";
import { effectivePixelAspect, thumbnailsNeedRefresh } from "@openreel/core/media/interpretation";
import { runThumbnailQueue } from "./thumbnail-queue";
import { hasStretchedRecoveryPoster } from "./recovery-thumbnails";

export { THUMBNAIL_CONCURRENCY } from "./thumbnail-queue";

/**
 * Thumbnails and filmstrips are drawn at the display aspect: stretched by the effective pixel aspect
 * when generated. This keeps them in step with "Interpret footage": whenever a video item's effective
 * pixel aspect no longer matches the one its stored frames were generated for, they are regenerated.
 * Square-pixel (legacy) media never has a mismatch, so it is never touched.
 */
export interface ThumbnailRegenerator {
  generateThumbnailsForMedia(
    file: File | Blob,
    mediaType: "video" | "audio" | "image",
    options?: { pixelAspect?: number },
  ): Promise<{ timestamp: number; dataUrl: string }[]>;
}

export interface ProjectHandle {
  getProject(): Project;
  setProject(project: Project): void;
  busy?(): boolean;
  /** Changes even when the same project is reopened. */
  session?(): object;
}

function needsFilmstrip(item: MediaItem): boolean {
  return item.type === "video" && !!item.blob && (thumbnailsNeedRefresh(item) || hasStretchedRecoveryPoster(item));
}

export function staleThumbnailItems(project: Project): MediaItem[] {
  return project.mediaLibrary.items.filter(needsFilmstrip);
}

/** Failed attempts back off instead of being final, and are forgotten when the item's blob changes. */
let failed = new WeakMap<Blob, Map<string, number>>();
export const THUMBNAIL_RETRY_BACKOFF_MS = 30_000;

function recordFailure(key: string, blob: Blob) {
  const attempts = failed.get(blob) ?? new Map<string, number>();
  attempts.set(key, Date.now());
  failed.set(blob, attempts);
}

// Publishing a filmstrip notifies the media subscription synchronously.
// Fold those notifications into a final rescan instead of starting a new
// pair of workers for every completed item.
const refreshes = new WeakMap<object, { again: boolean; done: Promise<void> }>();
const sessionOf = (handle: ProjectHandle) => handle.session?.() ?? handle;

export function refreshStaleThumbnails(handle: ProjectHandle, bridge: ThumbnailRegenerator): Promise<void> {
  const session = sessionOf(handle);
  const active = refreshes.get(session);
  if (active) {
    active.again = true;
    return active.done;
  }

  const job = {
    again: false,
    done: Promise.resolve().then(async () => {
      try {
        do {
          job.again = false;
          if (sessionOf(handle) !== session) return;
          await refreshPass(handle, bridge, session);
        } while (job.again);
      } finally {
        refreshes.delete(session);
      }
    }),
  };
  refreshes.set(session, job);
  return job.done;
}

export function pendingThumbnailRefresh(handle: ProjectHandle): Promise<void> | undefined {
  return refreshes.get(sessionOf(handle))?.done;
}

async function refreshPass(handle: ProjectHandle, bridge: ThumbnailRegenerator, session: object): Promise<void> {
  const project = handle.getProject();
  const queue = staleThumbnailItems(project);
  if (!queue.length) return;
  const projectId = project.id;
  const ready = new Map<string, {
    blob: Blob;
    pixelAspect: number;
    thumbs: { timestamp: number; dataUrl: string }[];
  }>();

  // Rebuild the membership check only when the bin changes. Removed,
  // relinked or edited items from this snapshot can skip the decoder.
  let snapshot = project.mediaLibrary.items;
  let present: Set<MediaItem> | undefined;
  await runThumbnailQueue(queue, {
    cancelled: () => handle.getProject().id !== projectId || sessionOf(handle) !== session,
    busy: () => handle.busy?.() ?? false,
    showFirstImmediately: true,
    async decode(item) {
      const { blob } = item;
      if (!blob) return false;
      const current = handle.getProject().mediaLibrary.items;
      if (current !== snapshot) {
        snapshot = current;
        present = new Set(current);
      }
      if (present && !present.has(item)) return false;
      const pixelAspect = effectivePixelAspect(item);
      const key = `${item.id}:${pixelAspect}`;
      const attempt = failed.get(blob)?.get(key);
      if (attempt !== undefined && Date.now() - attempt < THUMBNAIL_RETRY_BACKOFF_MS) return false;
      try {
        const thumbs = await bridge.generateThumbnailsForMedia(blob, "video", { pixelAspect });
        if (thumbs.length) {
          failed.get(blob)?.delete(key);
          ready.set(item.id, { blob, pixelAspect, thumbs });
          return true;
        }
      } catch {
        // A bad source should not prevent the other cards from loading.
      }
      recordFailure(key, blob);
      return false;
    },
    publish() {
      const latest = handle.getProject();
      let changed = false;
      const items = latest.mediaLibrary.items.map(item => {
        const update = ready.get(item.id);
        if (!update || item.blob !== update.blob || !needsFilmstrip(item)
          || Math.abs(effectivePixelAspect(item) - update.pixelAspect) > 1e-6) return item;
        const { thumbs, pixelAspect } = update;
        const { thumbnailPixelAspect: _previous, ...rest } = item;
        changed = true;
        return {
          ...rest,
          thumbnailUrl: thumbs[0].dataUrl,
          filmstripThumbnails: thumbs.map(t => ({ timestamp: t.timestamp, url: t.dataUrl })),
          ...(Math.abs(pixelAspect - 1) > 1e-6 ? { thumbnailPixelAspect: pixelAspect } : {}),
        };
      });
      ready.clear();
      if (changed) handle.setProject({ ...latest, mediaLibrary: { ...latest.mediaLibrary, items } });
    },
  });
}

/** Test hook. */
export function resetThumbnailRefreshState(): void {
  failed = new WeakMap();
}
