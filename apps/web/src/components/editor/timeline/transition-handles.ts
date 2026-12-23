import type { Clip, Track, Transition, TransitionEdge } from "@openreel/core";
import { findIndexedItem } from "../../../utils/indexed-item";

export const TRANSITION_ADJACENCY_TOLERANCE = 0.05;

export interface ResolvedTransitionHandle {
  clipA: Clip;
  clipB?: Clip;
  edge?: TransitionEdge;
  centerX: number;
  transition?: Transition;
}

export function resolveTransitionHandles(
  track: Track,
  pixelsPerSecond: number,
  isEligibleClip: (clip: Clip) => boolean = () => true,
): ResolvedTransitionHandle[] {
  const sorted = track.clips
    .filter(isEligibleClip)
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
  const handles: ResolvedTransitionHandle[] = [];
  const joins = new Map<string, Transition[]>();
  const edges: Transition[] = [];
  for (const transition of track.transitions) {
    if (!transition.clipBId) {
      edges.push(transition);
      continue;
    }
    // Preserve the first matching pair in imported projects with duplicates.
    const candidates = joins.get(transition.clipAId);
    if (candidates) candidates.push(transition);
    else joins.set(transition.clipAId, [transition]);
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const clipA = sorted[i];
    const clipB = sorted[i + 1];
    const gap = Math.abs(clipB.startTime - (clipA.startTime + clipA.duration));
    if (gap > TRANSITION_ADJACENCY_TOLERANCE) continue;

    const transition = joins.get(clipA.id)?.find((t) => t.clipBId === clipB.id);

    handles.push({
      clipA,
      clipB,
      transition,
      centerX: clipB.startTime * pixelsPerSecond,
    });
  }

  for (const transition of edges) {
    const clip = findIndexedItem(sorted, transition.clipAId);
    if (!clip) continue;
    const edge = transition.edge ?? "out";
    handles.push({
      clipA: clip,
      edge,
      transition,
      centerX:
        (edge === "in" ? clip.startTime : clip.startTime + clip.duration) *
        pixelsPerSecond,
    });
  }

  return handles.sort((a, b) => a.centerX - b.centerX);
}
