import type { Clip } from "@openreel/core";

type TimedItem = Pick<Clip, "id" | "startTime" | "duration">;
// Essential Graphics use the instance's timing but select its anchor layer.
type GraphicBar = { instance: TimedItem; anchorId: string };

/**
 * Clips that must stay mounted while a pointer gesture (drag/trim) is in
 * progress. A dragged clip keeps its authored startTime until drop, so scrolling
 * during the drag would otherwise cull the element that owns the gesture.
 */
const pinnedClipIds = new Map<string, number>();

export const pinTimelineClip = (clipId: string): (() => void) => {
  pinnedClipIds.set(clipId, (pinnedClipIds.get(clipId) ?? 0) + 1);
  return () => {
    const next = (pinnedClipIds.get(clipId) ?? 1) - 1;
    if (next <= 0) pinnedClipIds.delete(clipId);
    else pinnedClipIds.set(clipId, next);
  };
};

export const isTimelineClipPinned = (clipId: string): boolean => pinnedClipIds.has(clipId);

/**
 * Off-screen selected clips stay mounted only for small selections (a handful of clips a user is editing by
 * hand). A select-all or a big marquee is applied through the store, so mounting every selected clip would
 * defeat the virtualisation exactly when a sequence is large.
 */
export const MAX_MOUNTED_OFFSCREEN_SELECTION = 32;

/**
 * Clips intersecting the scrolled viewport plus half a viewport of lookahead per
 * side. Keep active gestures and small selections mounted. Unknown viewport
 * width disables culling so first paint never drops clips.
 */
export function getVisibleClips<T extends TimedItem | GraphicBar>(
  clips: readonly T[],
  scrollX: number,
  viewportWidth: number,
  pixelsPerSecond: number,
  selectedClipIds: readonly string[] = [],
  overscan = viewportWidth / 2,
): T[] {
  if (viewportWidth <= 0 || pixelsPerSecond <= 0 || clips.length === 0) {
    return clips.slice();
  }
  const from = scrollX - overscan;
  const to = scrollX + viewportWidth + overscan;
  const keepSelected =
    selectedClipIds.length > 0 && selectedClipIds.length <= MAX_MOUNTED_OFFSCREEN_SELECTION
      ? new Set(selectedClipIds)
      : null;
  return clips.filter((item: TimedItem | GraphicBar) => {
    const clip = "startTime" in item ? item : item.instance;
    const left = clip.startTime * pixelsPerSecond;
    const right = left + clip.duration * pixelsPerSecond;
    if (right >= from && left <= to) return true;
    const selectionId = "startTime" in item ? clip.id : item.anchorId;
    return (keepSelected?.has(selectionId) ?? false) || pinnedClipIds.has(clip.id);
  });
}
