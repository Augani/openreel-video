import type { MediaItem } from "@openreel/core";

// Both preview decode and proxy validation read this collection repeatedly.
// Media actions publish a new items array on import, removal or relink. Keep
// offsets, not media objects, so a lookup always returns the live source.
type Index = { length: number; positions: Map<string, number> };
const indices = new WeakMap<readonly MediaItem[], Index>();

export function findMediaItem(items: readonly MediaItem[], id: string): MediaItem | undefined {
  if (items.length < 32) return items.find(item => item.id === id);
  let index = indices.get(items);
  if (!index || index.length !== items.length) {
    const positions = new Map<string, number>();
    for (let i = items.length - 1; i >= 0; i--) positions.set(items[i].id, i);
    index = { length: items.length, positions };
    indices.set(items, index);
  }
  const position = index.positions.get(id);
  if (position === undefined) return undefined;
  const item = items[position];
  if (item.id === id) return item;
  // A caller reordered a working copy in place. Do not return another source.
  indices.delete(items);
  return items.find(candidate => candidate.id === id);
}
