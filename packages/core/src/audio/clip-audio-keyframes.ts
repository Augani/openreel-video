import type { AutomationPoint, Clip, Keyframe } from "../types/timeline";
import { easeKeyframeSegment } from "../animation/keyframe-easing";

export type ClipAudioLane = "volume" | "pan";
type NumericKey = Keyframe & { value: number };
export interface ClipAudioGraph {
  /** Editable keys, including anchors retained outside a cut. */
  keys: NumericKey[];
  /** Clip-local ramps consumed by Web Audio. Never serialized as an automation lane. */
  points: AutomationPoint[];
}

export function audioKeyframeLane(property: string): ClipAudioLane | undefined {
  if (property === "volume" || property === "audio.volume") return "volume";
  if (property === "pan" || property === "audio.pan") return "pan";
}

const byKeys = new WeakMap<readonly Keyframe[], Partial<Record<ClipAudioLane, ClipAudioGraph>>>();

/**
 * Web Audio consumes piecewise linear ramps. Keep linear keys exact, step holds
 * within one audio sample and approximate eased segments at 10 ms intervals
 * with a fixed budget for extra points on long timelines.
 */
function buildCurve(input: NumericKey[], lane: ClipAudioLane): ClipAudioGraph {
  input.sort((a, b) => a.time - b.time);
  const keys = input.filter((k, i) => k.time !== input[i + 1]?.time);
  const points: AutomationPoint[] = [];
  const eased = keys.filter(k => k.easing !== "linear" && k.easing !== "hold").length;
  const extraPerSegment = Math.floor(4096 / Math.max(1, eased));
  const add = (time: number, value: number) => {
    const clamped = lane === "pan" ? Math.max(-1, Math.min(1, value)) : Math.max(0, Math.min(4, value));
    points.push({ time, value: clamped });
  };

  // The graph holds the first key rather than ramping from the static value.
  if (keys[0].time > 0) add(0, keys[0].value);
  for (let i = 0; i < keys.length; i++) {
    const a = keys[i], b = keys[i + 1];
    const start = Math.max(0, a.time);
    if (!b) {
      add(start, a.value);
      break;
    }
    if (b.time <= 0) continue;
    const duration = b.time - start;
    if (a.easing === "hold") {
      add(start, a.value);
      add(b.time - Math.min(1 / 192000, duration / 2), a.value);
      continue;
    }
    const steps = a.easing === "linear" ? 1 : Math.min(1 + extraPerSegment, Math.ceil(duration * 100));
    for (let s = 0; s < steps; s++) {
      const time = start + duration * s / steps;
      const progress = easeKeyframeSegment((time - a.time) / (b.time - a.time), a);
      add(time, a.value + (b.value - a.value) * progress);
    }
  }
  return { keys, points };
}

/** An explicit clip lane takes precedence. Graph keys stay editable after clearing it. */
export function getClipAudioGraph(
  clip: Pick<Clip, "automation" | "keyframes">,
  lane: ClipAudioLane,
): ClipAudioGraph | undefined {
  const keys = clip.keyframes;
  if (clip.automation?.[lane]?.length || !keys?.length) return;
  let graphs = byKeys.get(keys);
  if (!graphs) {
    graphs = {};
    const volume: NumericKey[] = [], pan: NumericKey[] = [];
    for (const key of keys) {
      const kind = audioKeyframeLane(key.property);
      if (!kind || typeof key.value !== "number" || !Number.isFinite(key.value) || !Number.isFinite(key.time)) continue;
      (kind === "pan" ? pan : volume).push(key as NumericKey);
    }
    if (volume.length) graphs.volume = buildCurve(volume, "volume");
    if (pan.length) graphs.pan = buildCurve(pan, "pan");
    byKeys.set(keys, graphs);
  }
  return graphs[lane];
}
