import { createMediaImageBitmap, mediaImageVersion, type MediaItem } from "@openreel/core";
import { bitmapByteSize, type PreviewBitmapCache } from "./bitmap-cache";
import { planNativeStills } from "./native-clip-plan";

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
export function createNativeStills<T extends Still>(
  entries: readonly T[],
  cache: PreviewBitmapCache,
  isCurrent: () => boolean,
  decode = createMediaImageBitmap,
) {
  const planAt = planNativeStills(entries);
  let visible: readonly T[] = [];
  let ahead: readonly T[] | undefined;
  const pending = new Map<string, Promise<void>>();
  const failed = new Set<string>();

  const load = (entry: T) => {
    const { clip: { id }, mediaItem: item } = entry;
    const blob = item.blob;
    if (!blob) {
      cache.delete(id);
      return;
    }
    if (failed.has(id)) return;
    const version = mediaImageVersion(item);
    const cached = cache.peek(id);
    if (cached) {
      const source = sources.get(cached);
      if (source?.blob === blob && source.version === version) return;
      cache.delete(id);
    }
    if (pending.has(id)) return pending.get(id);
    const request = decode(item)
      .then(bitmap => {
        const onScreen = visible.includes(entry);
        if (!isCurrent() || (!onScreen && !ahead?.includes(entry))) {
          bitmap.close();
          return;
        }
        if (!onScreen) {
          // Don't evict a photo that is on screen to warm the next one.
          let needed = bitmapByteSize(bitmap);
          for (const active of visible) {
            const current = cache.get(active.clip.id);
            if (current) needed += bitmapByteSize(current);
          }
          if (needed > cache.maxBytes) {
            bitmap.close();
            return;
          }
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
      visible = planAt(time).visible;
      // Decode only the first frame's layers. Keep peak decode memory bounded.
      for (const entry of visible) {
        if (!isCurrent()) return;
        await load(entry);
      }
    },
    at(time: number) {
      const plan = planAt(time);
      if (visible !== plan.visible) {
        visible = plan.visible;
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
  };
}
