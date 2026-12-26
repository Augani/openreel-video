import {
  audioKeyframeLane, getClipAudioGraph, type AutomationPoint, type Clip, type ClipAudioLane, type Keyframe,
} from "@openreel/core";

/** Keep off-clip anchors for interpolation after a trim, but do not draw or drag them. */
export function audioGraphControls(clip: Clip, lane: ClipAudioLane) {
  return getClipAudioGraph(clip, lane)?.keys.filter(key => key.time >= 0 && key.time <= clip.duration);
}

/** Map a point drag, insert or removal back to authored keys without replacing easing or handles. */
export function editAudioGraph(
  clip: Clip, lane: ClipAudioLane, points: readonly AutomationPoint[],
  createId: () => string = () => crypto.randomUUID(),
): Keyframe[] {
  const graph = getClipAudioGraph(clip, lane);
  if (!graph) throw new Error("Missing audio graph");
  const editable = audioGraphControls(clip, lane)!;
  const byTime = new Map(editable.map(key => [key.time, key]));
  const unaffected = clip.keyframes.filter(key =>
    audioKeyframeLane(key.property) !== lane || key.time < 0 || key.time > clip.duration);
  const changed = points.map(({ time, value }, i): Keyframe => {
    // A drag cannot cross a neighboring point. Inserting and deleting keep the other times.
    const source = editable.length === points.length ? editable[i] : byTime.get(time);
    return source ? { ...source, time, value } : {
      id: createId(), property: graph.keys[0].property, time, value, easing: "linear",
    };
  });
  return [...unaffected, ...changed].sort((a, b) => a.time - b.time);
}
