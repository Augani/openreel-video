import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** Library kinds that support pinning favourites and remembering recent picks. */
const kinds = ["font", "music", "sfx"] as const;
export type FavoriteKind = (typeof kinds)[number];

export const MAX_RECENTS = 8;

interface FavoritesState {
  favorites: Record<string, string[]>;
  recents: Record<string, string[]>;
  toggleFavorite: (kind: FavoriteKind, id: string) => void;
  pushRecent: (kind: FavoriteKind, id: string) => void;
  clearRecents: (kind: FavoriteKind) => void;
}

function restoreLibrary(value: unknown, limit?: number): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (!value || typeof value !== "object") return result;
  for (const kind of kinds) {
    const ids = (value as Record<string, unknown>)[kind];
    if (!Array.isArray(ids)) continue;
    const valid = ids.filter((item): item is string => typeof item === "string" && !!item.trim());
    result[kind] = [...new Set(valid)].slice(0, limit);
  }
  return result;
}

export const useFavoritesStore = create<FavoritesState>()(
  persist(
    (set) => ({
      favorites: {},
      recents: {},
      toggleFavorite: (kind, id) =>
        set((state) => {
          const current = state.favorites[kind] ?? [];
          const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
          return { favorites: { ...state.favorites, [kind]: next } };
        }),
      pushRecent: (kind, id) =>
        set((state) => {
          const current = state.recents[kind] ?? [];
          if (current[0] === id) return state;
          const next = [id, ...current.filter((item) => item !== id)].slice(0, MAX_RECENTS);
          return { recents: { ...state.recents, [kind]: next } };
        }),
      clearRecents: (kind) => set((state) => ({ recents: { ...state.recents, [kind]: [] } })),
    }),
    {
      name: "openreel-favorites",
      version: 1,
      merge(saved, current) {
        if (!saved || typeof saved !== "object") return current;
        return {
          ...current,
          favorites: restoreLibrary("favorites" in saved ? saved.favorites : undefined),
          recents: restoreLibrary("recents" in saved ? saved.recents : undefined, MAX_RECENTS),
        };
      },
      // A full or restricted browser store must never turn a successful
      // edit into a failed one. In that case keep pins for this session.
      storage: createJSONStorage(() => ({
        getItem(key) {
          try { return localStorage.getItem(key); } catch { return null; }
        },
        setItem(key, value) {
          try { localStorage.setItem(key, value); } catch { /* session only */ }
        },
        removeItem(key) {
          try { localStorage.removeItem(key); } catch { /* session only */ }
        },
      })),
    },
  ),
);

const EMPTY: readonly string[] = [];

export function useFavorites(kind: FavoriteKind): readonly string[] {
  return useFavoritesStore((state) => state.favorites[kind] ?? EMPTY);
}

export function useRecents(kind: FavoriteKind): readonly string[] {
  return useFavoritesStore((state) => state.recents[kind] ?? EMPTY);
}

/** Stable sort that moves favourites to the front, keeping the original order otherwise. */
export function pinFavorites<T>(items: readonly T[], idOf: (item: T) => string, favorites: readonly string[]): T[] {
  if (!favorites.length) return [...items];
  const pinned = new Set(favorites);
  return [...items.filter((item) => pinned.has(idOf(item))), ...items.filter((item) => !pinned.has(idOf(item)))];
}
