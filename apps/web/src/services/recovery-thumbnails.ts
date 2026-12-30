import type { MediaItem, Project } from "@openreel/core";
import { thumbnailsNeedRefresh } from "@openreel/core/media/interpretation";
import { generateThumbnailFromBlob } from "../utils/media-recovery";
import { THUMBNAIL_CONCURRENCY } from "./thumbnail-interpretation";

export interface PosterSource {
  index: number;
  id: string;
  blob: Blob;
}

interface RecoveryTarget {
  getProject(): Project;
  publish(project: Project): void;
  busy(): boolean;
  signal: AbortSignal;
}

function stillNeeded(item: MediaItem, blob: Blob): boolean {
  return item.type === "video" && item.blob === blob && !item.thumbnailUrl
    && !item.isPlaceholder && !thumbnailsNeedRefresh(item);
}

// Batch updates so a large bin doesn't re-render the editor per poster.
const BATCH_MS = 150;

export async function fillRecoveredPosters(sources: PosterSource[], target: RecoveryTarget): Promise<void> {
  const { signal } = target;
  const ready = new Map<string, { blob: Blob; url: string }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastUpdate = performance.now();

  const discard = () => {
    for (const poster of ready.values()) URL.revokeObjectURL(poster.url);
    ready.clear();
  };
  const publish = () => {
    if (signal.aborted || !ready.size) return;
    // Merge into the latest project. Edits, relinks and removals may have
    // happened while the video element was seeking.
    const project = target.getProject();
    let changed = false;
    const items = project.mediaLibrary.items.map(item => {
      const poster = ready.get(item.id);
      if (!poster || !stillNeeded(item, poster.blob)) return item;
      ready.delete(item.id);
      changed = true;
      return { ...item, thumbnailUrl: poster.url };
    });
    discard();
    if (changed) target.publish({ ...project, mediaLibrary: { ...project.mediaLibrary, items } });
  };
  const waitForEditor = async () => {
    while (!signal.aborted && target.busy()) {
      await new Promise(resolve => setTimeout(resolve, BATCH_MS));
    }
  };

  let next = 0;
  const decode = async () => {
    while (next < sources.length) {
      const { index, id, blob } = sources[next++];
      await waitForEditor();
      if (signal.aborted) return;
      const items = target.getProject().mediaLibrary.items;
      const item = items[index]?.id === id ? items[index] : items.find(item => item.id === id);
      if (!item || !stillNeeded(item, blob)) continue;
      try {
        const url = await generateThumbnailFromBlob(blob, "video", signal);
        if (!url) continue;
        ready.set(id, { blob, url });
        // Flush even if the last decoder stalls on a damaged file.
        timer ??= setTimeout(() => {
          timer = undefined;
          lastUpdate = performance.now();
          if (!target.busy()) publish();
        }, Math.max(0, BATCH_MS - (performance.now() - lastUpdate)));
      } catch {
        // One damaged video must not stall the other posters.
      }
    }
  };

  // Yield to the editor before starting any video work.
  await new Promise(resolve => setTimeout(resolve, 0));
  try {
    const workers = Math.min(THUMBNAIL_CONCURRENCY, sources.length);
    await Promise.all(Array.from({ length: workers }, decode));
    await waitForEditor();
    publish();
  } finally {
    clearTimeout(timer);
    discard();
  }
}
