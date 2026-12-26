/** The existing offscreen picture, before captions. The playback loop owns the set and the canvas. */
export interface LayerFrame {
  readonly time: number;
  readonly clipIds: ReadonlySet<string>;
}

/** Bridge short decoder gaps only. Never carry a picture into a cut, seek back or audio-only stretch. */
export function canHoldLayerFrame(
  picture: LayerFrame | null,
  time: number,
  clipIds: ReadonlySet<string>,
): boolean {
  if (!picture || !clipIds.size || clipIds.size !== picture.clipIds.size) return false;
  // Anchor to the decoded picture, so a sequence of misses cannot keep extending the hold.
  if (!(time > picture.time && time - picture.time <= 0.25)) return false;
  for (const id of clipIds) if (!picture.clipIds.has(id)) return false;
  return true;
}
