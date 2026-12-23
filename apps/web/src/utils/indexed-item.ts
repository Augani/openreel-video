interface Identified { readonly id: string }

// The editor publishes a new array for each change to its members. Keep
// offsets so replacing an object under the same id returns the live value.
// Indexing backwards preserves the first match when importing duplicates.
type Index = { length: number; positions: Map<string, number> };
const indices = new WeakMap<readonly Identified[], Index>();

export function findIndexedItem<T extends Identified>(items: readonly T[], id: string): T | undefined {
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
  // A caller reordered a working copy in place. Rebuild on the next lookup.
  indices.delete(items);
  return items.find(candidate => candidate.id === id);
}
