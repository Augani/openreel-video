import type { Clip } from "@openreel/core";
import { renderTransitionCanvas, type TrackTransition } from "./canvas-renderers";
import { DEFAULT_TRANSFORM, type ClipTransform } from "./types";

export interface PlaybackLayer {
  clip: Clip;
  transform: ClipTransform;
  frame: ImageBitmap | HTMLCanvasElement | OffscreenCanvas;
}

/**
 * Both sides have already gone through the regular frame decoder and effect stack.
 * A dissolve replaces only its inputs. The caller paints the result in the original
 * track's position alongside unrelated video, graphics, titles and subtitles.
 */
export async function blendPlaybackTransitions(
  frames: PlaybackLayer[],
  transitions: TrackTransition[],
  time: number,
  createBlank: () => HTMLCanvasElement,
  releaseAfterPaint: (cleanup: () => void) => void,
): Promise<PlaybackLayer[]> {
  if (transitions.length === 0) return frames;
  const blended: PlaybackLayer[] = [];
  const replaced = new Set<string>();
  let blank: HTMLCanvasElement | undefined;
  for (const { clipA, clipB, info } of transitions) {
    const first = frames.find(layer => layer.clip.id === clipA.id);
    const second = clipB ? frames.find(layer => layer.clip.id === clipB.id) : null;
    if (!first || (clipB && !second)) continue;
    const other = second?.frame ?? (blank ??= createBlank());
    const fadeIn = !clipB && info.edge === "in";
    try {
      const surface = await renderTransitionCanvas(
        info,
        fadeIn ? other : first.frame,
        fadeIn ? first.frame : other,
      );
      // The transition engine reuses one surface. Preserve its pixels before
      // another track renders a transition on the same sequence frame.
      const frame = await createImageBitmap(surface);
      releaseAfterPaint(() => frame.close());
      blended.push({ clip: clipA, transform: DEFAULT_TRANSFORM, frame });
      replaced.add(clipA.id);
      if (clipB) replaced.add(clipB.id);
    } catch (error) {
      console.warn("[Preview] Transition unavailable, using the visible clip on this track", error);
    }
  }

  // The decoder also opened the other side of each cut. On a failed blend,
  // paint only the clip whose timeline interval actually contains the playhead.
  return blended.concat(frames.filter(({ clip }) =>
    !replaced.has(clip.id) && time >= clip.startTime && time < clip.startTime + clip.duration,
  ));
}
