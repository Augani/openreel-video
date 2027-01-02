import type { MediaItem, Project } from "@openreel/core";
import { effectivePixelAspect } from "@openreel/core/media/interpretation";
import { generateThumbnailFromBlob } from "../utils/media-recovery";
import { runThumbnailQueue, THUMBNAIL_BATCH_MS, THUMBNAIL_CONCURRENCY } from "./thumbnail-queue";

export interface PosterSource {
  index: number;
  id: string;
  blob: Blob;
  interpreted: boolean;
}

interface RecoveryTarget {
  getProject(): Project;
  publish(project: Project): void;
  busy(): boolean;
  signal: AbortSignal;
  filmstrips: Promise<void> | undefined;
}

// Legacy blob: posters are square. Remember the exception only for the
// lifetime of this source, so resetting the interpretation can replace it.
const stretched = new WeakMap<Blob, string>();
export function hasStretchedRecoveryPoster(item: MediaItem): boolean {
  return !!item.blob && !!item.thumbnailUrl && stretched.get(item.blob) === item.thumbnailUrl;
}

function needsPoster(item: MediaItem, source: PosterSource): boolean {
  return item.type === "video" && item.blob === source.blob && !item.thumbnailUrl && !item.isPlaceholder;
}

export async function fillRecoveredPosters(sources: PosterSource[], target: RecoveryTarget): Promise<void> {
  const { signal } = target;
  const ready = new Map<string, { source: PosterSource; pixelAspect: number; url: string }>();
  const discard = () => {
    for (const poster of ready.values()) URL.revokeObjectURL(poster.url);
    ready.clear();
  };
  const lookup = ({ id, index }: PosterSource) => {
    const items = target.getProject().mediaLibrary.items;
    return items[index]?.id === id ? items[index] : items.find(item => item.id === id);
  };

  const buffering = { preloadSmallFiles: false };
  const fill = (queue: PosterSource[]) => runThumbnailQueue(queue, {
    cancelled: () => signal.aborted,
    busy: () => target.busy(),
    overlapEncoding: true,
    async decode(source, releaseDecoder) {
      const item = lookup(source);
      if (!item || !needsPoster(item, source)) return false;
      // The user may have changed the interpretation during the filmstrip pass.
      const pixelAspect = effectivePixelAspect(item);
      if (!source.interpreted && Math.abs(pixelAspect - 1) > 1e-6) return false;
      try {
        const url = await generateThumbnailFromBlob(source.blob, "video", signal, pixelAspect, {
          releaseDecoder, buffering,
        });
        if (!url) return false;
        ready.set(source.id, { source, pixelAspect, url });
        return true;
      } catch {
        return false;
      }
    },
    publish() {
      // Merge into the latest edit. Discard URLs for removed or relinked files.
      const project = target.getProject();
      let changed = false;
      const items = project.mediaLibrary.items.map(item => {
        const poster = ready.get(item.id);
        if (!poster || !needsPoster(item, poster.source)
          || Math.abs(effectivePixelAspect(item) - poster.pixelAspect) > 1e-6) return item;
        ready.delete(item.id);
        if (Math.abs(poster.pixelAspect - 1) > 1e-6) stretched.set(poster.source.blob, poster.url);
        changed = true;
        return { ...item, thumbnailUrl: poster.url };
      });
      discard();
      if (changed) target.publish({ ...project, mediaLibrary: { ...project.mediaLibrary, items } });
    },
  });

  const ordinary = sources.filter(source => !source.interpreted);
  // Give the timeline first use of the main thread before a batch of seeks.
  // One or two videos have no follow-up seeks to compete with the first frame.
  await new Promise<void>(resolve => {
    if (ordinary.length > THUMBNAIL_CONCURRENCY && typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout: THUMBNAIL_BATCH_MS });
    } else {
      setTimeout(resolve, 0);
    }
  });
  try {
    await fill(ordinary);
    if (signal.aborted || ordinary.length === sources.length) return;
    // Only interpreted videos still missing a poster need a fallback.
    await target.filmstrips;
    if (signal.aborted) return;
    await fill(sources.filter(source => source.interpreted && !lookup(source)?.thumbnailUrl));
  } finally {
    discard();
  }
}
