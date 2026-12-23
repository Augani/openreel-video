import { createMediaImageBitmap, mediaImageVersion, type MediaItem } from "@openreel/core";
import { bitmapByteSize, type PreviewBitmapCache } from "./bitmap-cache";
import { planPlaybackStills } from "./playback-clip-plan";

interface Still {
  clip: { id: string; startTime: number; duration: number };
  clipIndex: number;
  trackIndex: number;
  mediaItem: MediaItem;
}

// The cache survives a pause. Relinking or adjusting RAW settings can
// change the picture under the same clip id before the user resumes.
const sources = new WeakMap<ImageBitmap, { blob: Blob; version: string }>();

/** Keep first play independent of the number of photos later in the edit. */
export function createPlaybackStills<T extends Still>(
  entries: readonly T[],
  cache: PreviewBitmapCache,
  isCurrent: () => boolean,
  decode = createMediaImageBitmap,
) {
  const planAt = planPlaybackStills(entries);
  let visible: readonly T[] = [];
  let ahead: readonly T[] | undefined;
  const pending = new Map<string, Promise<void>>();
  const failed = new Set<string>();

  // Split the budget between simultaneous layers. Otherwise two 8K
  // photos can evict one another before the compositor paints either.
  let layerCount = 1;
  const layerBudget = () => Math.floor(cache.maxBytes / layerCount);
  const select = (plan: ReturnType<typeof planAt>) => {
    visible = plan.visible;
    // A background spanning the next cut must leave room to decode
    // the incoming overlay without disappearing during that cut.
    const cut = plan.next[0]?.clip.startTime ?? Infinity;
    let continuing = 0;
    for (const { clip } of visible) {
      if (clip.startTime + clip.duration > cut) continuing++;
    }
    layerCount = Math.max(1, visible.length, continuing ? continuing + plan.next.length : 0);
  };

  const fitsBesideVisible = (bytes: number) => {
    for (const active of visible) {
      // Touch these first so the LRU evicts inactive entries.
      const current = cache.get(active.clip.id);
      if (current) bytes += bitmapByteSize(current);
    }
    return bytes <= cache.maxBytes;
  };

  const load = (entry: T) => {
    const { clip: { id }, mediaItem: item } = entry;
    const blob = item.blob;
    if (!blob) {
      cache.delete(id);
      return;
    }
    if (failed.has(id)) return;
    const version = mediaImageVersion(item);
    const cached = cache.get(id);
    if (cached) {
      const source = sources.get(cached);
      const fits = !visible.includes(entry) || bitmapByteSize(cached) <= layerBudget();
      if (fits && source?.blob === blob && source.version === version) return;
      cache.delete(id);
    }
    if (pending.has(id)) return pending.get(id);
    if (!visible.includes(entry) && item.metadata?.width && item.metadata.height) {
      const bytes = item.metadata.width * item.metadata.height * 4;
      if (!fitsBesideVisible(Math.min(bytes, layerBudget()))) return;
    }
    const request = decode(item)
      .then(async bitmap => {
        if (!isCurrent() || (!visible.includes(entry) && !ahead?.includes(entry))) {
          bitmap.close();
          return;
        }
        const budget = layerBudget();
        if (bitmapByteSize(bitmap) > budget && budget >= 4) {
          const original = bitmap;
          // With very wide panoramas even a one-pixel edge must fit.
          const pixels = Math.floor(budget / 4);
          const scale = Math.min(
            Math.sqrt(pixels / (original.width * original.height)),
            pixels / Math.max(original.width, original.height),
          );
          try {
            bitmap = await createImageBitmap(original, {
              resizeWidth: Math.max(1, Math.floor(original.width * scale)),
              resizeHeight: Math.max(1, Math.floor(original.height * scale)),
              resizeQuality: "high",
            });
          } finally {
            original.close();
          }
        }
        const onScreen = visible.includes(entry);
        if (!isCurrent() || (!onScreen && !ahead?.includes(entry))) {
          bitmap.close();
          return;
        }
        if (!onScreen && !fitsBesideVisible(bitmapByteSize(bitmap))) {
          bitmap.close();
          return;
        }
        if (cache.set(id, bitmap)) sources.set(bitmap, { blob, version });
        else {
          bitmap.close();
          failed.add(id);
        }
      })
      .catch(error => {
        if (!isCurrent()) return;
        failed.add(id);
        console.warn("[Preview] Could not load image clip", id, error);
      })
      .finally(() => pending.delete(id));
    pending.set(id, request);
    return request;
  };

  const warm = async (next: readonly T[]) => {
    for (const entry of next) {
      if (!isCurrent() || ahead !== next) return;
      await load(entry);
    }
  };

  return {
    async prime(time: number) {
      select(planAt(time));
      // Decode only the first frame's layers. Keep peak decode memory bounded.
      for (const entry of visible) {
        if (!isCurrent()) return;
        await load(entry);
      }
    },
    at(time: number) {
      const plan = planAt(time);
      if (visible !== plan.visible) {
        select(plan);
        for (const entry of visible) void load(entry);
      }
      const next = plan.next[0] && plan.next[0].clip.startTime - time <= 1 ? plan.next : undefined;
      if (next !== ahead) {
        ahead = next;
        if (next) void warm(next);
      }
      return visible;
    },
    bitmap(entry: T) {
      const bitmap = cache.get(entry.clip.id);
      // Memory pressure can evict even an active bitmap after priming.
      if (!bitmap) void load(entry);
      return bitmap;
    },
    // Multi-track compositing can wait for an in-flight warmup. The native
    // video path keeps drawing without blocking the browser's video clock.
    async readyBitmap(entry: T) {
      if (!isCurrent()) return;
      await load(entry);
      return isCurrent() ? cache.get(entry.clip.id) : undefined;
    },
  };
}
