import type { Project } from "../types/project";
import type { Clip, Effect } from "../types/timeline";
import { effectiveTimeInterpolation } from "../video/time-interpolation/types";
import {
  framesInRange,
  normalizeRanges,
  type FrameRange,
  type TimeRange,
} from "./time-ranges";

/**
 * none   - plain media, plays without rendering (no bar)
 * cached - a render exists for the segment (green)
 * light  - needs a render but should play in real time (yellow)
 * heavy  - effects-heavy, unlikely to play in real time (red)
 */
export type RenderStatusLevel = "none" | "cached" | "light" | "heavy";

export interface RenderStatusSegment {
  readonly start: number;
  readonly end: number;
  readonly level: RenderStatusLevel;
  /** Estimated ms to produce one frame live (0 for none/cached). */
  readonly estimatedMs: number;
  readonly reasons: readonly string[];
}

const REFERENCE_PIXELS = 1920 * 1080;

/** Estimated GPU/CPU milliseconds per 1080p frame for each effect type at neutral-ish params. */
const EFFECT_BASE_MS: Readonly<Record<string, number>> = {
  brightness: 0.8,
  contrast: 0.8,
  saturation: 0.8,
  hue: 0.8,
  temperature: 0.8,
  tint: 0.8,
  tonal: 1,
  exposure: 0.8,
  vibrance: 1,
  "hsl-secondary": 6,
  grayscale: 0.6,
  sepia: 0.6,
  invert: 0.6,
  vignette: 1.5,
  grain: 2,
  sharpen: 3,
  "unsharp-mask": 4,
  blur: 5,
  "gaussian-blur": 5,
  "directional-blur": 6,
  "motion-blur": 8,
  "radial-blur": 10,
  "chromatic-aberration": 3,
  glow: 6,
  shadow: 4,
  chromaKey: 4,
  mosaic: 1.5,
  posterize: 1.2,
  mirror: 1.2,
  threshold: 1.2,
  "lens-distortion": 3,
  "find-edges": 4,
  emboss: 4,
  halftone: 5,
  "vhs-glitch": 6,
  crop: 1,
  skew: 1.5,
  // wave 7 effects: measured 1080p GPU cost, rounded up (heavier = multi-tap)
  "camera-blur": 9,
  "channel-blur": 12,
  "tilt-shift": 9,
  "turbulent-displace": 7,
  "lens-flare": 6,
  noise: 7,
  "color-emboss": 7,
  // repair effects: dehaze and deband are multi-tap passes; deflicker reads its neighbour frames
  dehaze: 10,
  deband: 6,
  deflicker: 8,
  // creative: lumetri-creative is one 3x3 pass, lens-correction three bilinear taps
  "lumetri-creative": 5,
  "lens-correction": 6,
};

function paramNumber(params: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return 0;
}

/** Cost of one enabled effect, scaled by the parameters that dominate its work. */
export function estimateEffectMs(effect: Effect): number {
  if (!effect.enabled) return 0;
  const type = effect.type;
  const params = effect.params ?? {};
  let ms = EFFECT_BASE_MS[type] ?? (type.startsWith("shader") ? 6 : 4);
  if (type === "blur" || type === "gaussian-blur" || type === "directional-blur" || type === "glow") {
    ms += Math.min(40, Math.max(0, paramNumber(params, "radius", "amount", "size", "blur"))) * 0.55;
  } else if (type === "motion-blur") {
    ms += Math.min(80, paramNumber(params, "distance")) * 0.2;
  } else if (type === "radial-blur") {
    ms += Math.min(60, paramNumber(params, "amount")) * 0.2;
  } else if (type === "shadow") {
    ms += Math.min(40, paramNumber(params, "blur")) * 0.4;
  }
  return ms;
}

function gradingMs(clip: Clip): number {
  const grading = clip.colorGrading;
  if (!grading) return 0;
  let ms = 0;
  if (grading.colorWheels) ms += 1.5;
  if (grading.curves) ms += 1.5;
  if (grading.hsl) ms += 1.5;
  if (typeof grading.temperature === "number" && grading.temperature !== 0) ms += 0.8;
  if (typeof grading.tint === "number" && grading.tint !== 0) ms += 0.8;
  if (grading.tone) ms += 0.5;
  if (grading.vignette && grading.vignette.amount !== 0) ms += 1;
  if (grading.lut) ms += 4;
  return ms;
}

interface IntervalCost {
  readonly estimatedMs: number;
  readonly reasons: string[];
}

interface Work {
  readonly costs: readonly number[];
  readonly reasons: readonly string[];
  readonly visualClip?: boolean;
}

const BASE_CLIP_MS = 2;
const PLAIN_CLIP: Work = { costs: [BASE_CLIP_MS], reasons: [], visualClip: true };

/** Keep individual terms so their addition order (including rounding) is unchanged. */
function clipWork(clip: Clip, pixelScale: number, maskFeathers?: number[]): Work {
  const costs = [BASE_CLIP_MS];
  const reasons: string[] = [];
  for (const effect of clip.effects) {
    const cost = estimateEffectMs(effect);
    if (cost <= 0) continue;
    costs.push(cost * pixelScale);
    reasons.push(effect.type);
  }
  const grade = gradingMs(clip);
  if (grade > 0) {
    costs.push(grade * pixelScale);
    reasons.push(clip.colorGrading?.lut ? "LUT" : "color grade");
  }
  if (clip.chromaKey?.enabled) {
    costs.push(4 * pixelScale);
    reasons.push("chroma key");
  }
  if (clip.blendMode && clip.blendMode !== "normal") {
    costs.push(1.5 * pixelScale);
    reasons.push("blend mode");
  }
  if (clip.objectRemoval?.enabled) {
    costs.push(3 * pixelScale);
    reasons.push("remove object");
  }
  if (clip.stabilization?.enabled) {
    costs.push(8 * pixelScale);
    reasons.push("stabilization");
  }
  const interpolation = effectiveTimeInterpolation(clip);
  if (interpolation === "opticalFlow") {
    // Dense optical flow and warping dominate the frame cost until Render In to Out caches the segment.
    costs.push((clip.interpolationQuality === "low" ? 45 : clip.interpolationQuality === "high" ? 140 : 80) * pixelScale);
    reasons.push("optical flow");
  } else if (interpolation === "frameBlending") {
    costs.push(6 * pixelScale);
    reasons.push("frame blending");
  }
  if ((clip.speed ?? 1) !== 1 || (clip.speedKeyframes?.length ?? 0) > 0) {
    costs.push(1.5);
    reasons.push("retime");
  }
  for (const feathering of maskFeathers ?? []) {
    costs.push((4 + Math.min(100, feathering) * 0.2) * pixelScale);
    reasons.push("mask");
  }
  if (clip.keyframes.length > 0 || clip.emphasisAnimation) {
    costs.push(0.5);
    reasons.push("animation");
  }
  return reasons.length ? { costs, reasons, visualClip: true } : PLAIN_CLIP;
}

interface ScheduledWork {
  readonly order: number;
  readonly end: number;
  readonly work: Work;
}

/** Only index IDs in use. A new sequence can share a bin with thousands of unused sources. */
function audioOnlyIds(project: Project): Set<string> {
  const pending = new Set<string>();
  for (const track of project.timeline.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) pending.add(clip.mediaId);
  }
  const audio = new Set<string>();
  for (const item of project.mediaLibrary.items) {
    if (pending.size === 0) break;
    // As with Array.find, only the first occurrence of each ID counts.
    if (pending.delete(item.id) && item.type === "audio" && !item.id.startsWith("compound:")) {
      audio.add(item.id);
    }
  }
  return audio;
}

/**
 * Resolve transition endpoints and price each effect once. Every cut has a
 * bucket, including silent cuts, since measured costs are queried per interval.
 */
function scheduleWork(project: Project, duration: number, scale: number) {
  const starts = new Map<number, ScheduledWork[]>([[0, []], [duration, []]]);
  const bound = (time: number, fallback: number) => {
    // Keep a missing in/out point from introducing a NaN cut in an imported timeline.
    const clamped = Math.max(0, Math.min(duration, time));
    return Number.isNaN(clamped) ? fallback : clamped;
  };
  let order = 0;
  const add = (start: number, end: number, work?: Work) => {
    const from = bound(start, 0);
    const to = bound(end, duration);
    if (!starts.has(to)) starts.set(to, []);
    const group = starts.get(from);
    if (work && from < to) {
      const item = { work, order: order++, end: to };
      // Most cuts start one item. Avoid reserving extra array capacity at every cut.
      if (group?.length) group.push(item);
      else starts.set(from, [item]);
    } else if (!group) {
      starts.set(from, []);
    }
  };

  const audio = audioOnlyIds(project);
  const transitionWork = { costs: [5 * scale], reasons: ["transition"] };
  const maskFeathers = new Map<string, number[]>();
  for (const mask of project.masks ?? []) {
    const values = maskFeathers.get(mask.clipId);
    if (values) values.push(mask.feathering);
    else maskFeathers.set(mask.clipId, [mask.feathering]);
  }
  for (const track of project.timeline.tracks) {
    if (track.hidden) continue;
    const clips = new Map<string, Clip>();
    for (const clip of track.clips) {
      const { id, startTime } = clip;
      if (track.transitions?.length && !clips.has(id)) clips.set(id, clip);
      const end = startTime + clip.duration;
      const silent = audio.has(clip.mediaId) || startTime >= duration || end <= 0 || end <= startTime;
      add(startTime, end, silent ? undefined : clipWork(clip, scale, maskFeathers.get(id)));
    }
    for (const transition of track.transitions ?? []) {
      const a = clips.get(transition.clipAId);
      if (!a) continue;
      const b = transition.clipBId ? clips.get(transition.clipBId) : undefined;
      const d = Math.max(0, transition.duration);
      const cut = transition.edge === "in"
        ? a.startTime
        : b ? b.startTime : a.startTime + a.duration;
      const start = cut - d;
      const end = cut + d;
      if (start <= end) add(start, end, transitionWork);
    }
  }
  for (const layer of project.adjustmentLayers ?? []) {
    const work = layer.enabled ? {
      costs: [2, ...layer.effects.map((effect) => estimateEffectMs(effect) * scale)],
      reasons: layer.effects.map((effect) => `adjustment ${effect.type}`),
    } : undefined;
    add(layer.startTime, layer.startTime + layer.duration, work);
  }
  const addOverlay = (start: number, length: number, work?: Work) => {
    const end = start + length;
    add(start, end, start < end ? work : undefined);
  };
  for (const instance of project.motionInstances ?? []) {
    addOverlay(instance.startTime, instance.duration, { costs: [8 * scale], reasons: ["motion graphics"] });
  }
  for (const particle of project.particleEffects ?? []) {
    const work = particle.enabled ? { costs: [6], reasons: ["particles"] } : undefined;
    addOverlay(particle.startTime, particle.duration, work);
  }
  for (const nested of project.nestedInstances ?? []) {
    addOverlay(nested.startTime, nested.duration, { costs: [6 * scale], reasons: ["nested sequence"] });
  }
  return starts;
}

function intervalCost(active: readonly ScheduledWork[], scale: number): IntervalCost | undefined {
  // Gaps and a single unprocessed picture need no render. Two pictures always composite.
  const first = active[0]?.work;
  if (!first || (active.length === 1 && first.visualClip && !first.reasons.length)) return;
  let estimatedMs = 0;
  let layers = 0;
  const reasons = new Set<string>();
  for (const { work } of active) {
    if (work.visualClip) layers++;
    for (const cost of work.costs) estimatedMs += cost;
    for (const reason of work.reasons) reasons.add(reason);
  }
  if (layers >= 2) {
    estimatedMs += (layers - 1) * 1.5 * scale;
    reasons.add("multi-layer composite");
  }
  return { estimatedMs, reasons: [...reasons] };
}

export interface RenderStatusOptions {
  readonly cachedRuns: readonly FrameRange[];
  /** Mean measured live frame cost (ms) for a time range, when playback has sampled it. */
  readonly measuredMs?: (range: TimeRange) => number | undefined;
  /** Segments at or below this fraction of the frame budget count as real-time. Default 0.6. */
  readonly heavyFraction?: number;
}

/** Classify an estimated/measured per-frame cost against the frame budget. */
export function classifyCost(
  estimatedMs: number,
  measuredMs: number | undefined,
  frameRate: number,
  heavyFraction = 0.6,
): "light" | "heavy" {
  const budget = 1000 / Math.max(1, frameRate);
  if (measuredMs !== undefined) return measuredMs > budget * 1.15 ? "heavy" : "light";
  return estimatedMs > budget * heavyFraction ? "heavy" : "light";
}

/**
 * Build the render-status bar: the timeline split into segments whose cost
 * class is constant, with fully cached stretches reported green. Pure.
 */
export function buildRenderStatusSegments(
  project: Project,
  options: RenderStatusOptions,
): RenderStatusSegment[] {
  const fps = project.settings.frameRate;
  const duration = Math.max(project.timeline.duration, 0);
  if (!(duration > 0) || !(fps > 0)) return [];
  const scale = Math.max(0.1, (project.settings.width * project.settings.height) / REFERENCE_PIXELS);
  const starts = scheduleWork(project, duration, scale);
  const bounds = [...starts.keys()].sort((a, b) => a - b);
  const cachedTimeRanges = normalizeRanges(
    options.cachedRuns.map((run) => ({ start: run.start / fps, end: (run.end + 1) / fps })),
  );
  const out: RenderStatusSegment[] = [];

  let firstRun = 0;
  let active: ScheduledWork[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const interval = { start: bounds[i], end: bounds[i + 1] };
    // Advance even at sub-frame cuts. Preserve project order for reasons and floating-point sums.
    const entering = starts.get(interval.start)!;
    active = active.filter((item) => item.end > interval.start);
    if (!active.length) active = entering;
    else if (entering.length) active = active.concat(entering).sort((a, b) => a.order - b.order);
    if (interval.end - interval.start < 1e-6) continue;
    const cost = intervalCost(active, scale);
    if (!cost) {
      out.push({ ...interval, level: "none", estimatedMs: 0, reasons: [] });
      continue;
    }
    const { estimatedMs, reasons } = cost;
    const measured = options.measuredMs?.(interval);
    const level = classifyCost(estimatedMs, measured, fps, options.heavyFraction);
    // Runs are sorted and disjoint. Past runs can never intersect a later interval.
    while (firstRun < cachedTimeRanges.length && cachedTimeRanges[firstRun].end <= interval.start) firstRun++;
    const next = cachedTimeRanges[firstRun];
    if (!next || next.start >= interval.end || !framesInRange(interval, fps)) {
      out.push({ ...interval, level, estimatedMs, reasons });
      continue;
    }
    let cursor = interval.start;
    for (let j = firstRun; j < cachedTimeRanges.length; j++) {
      const run = cachedTimeRanges[j];
      if (run.start >= interval.end) break;
      const start = Math.max(run.start, interval.start);
      const end = Math.min(run.end, interval.end);
      if (start - cursor > 1e-6) {
        out.push({ start: cursor, end: start, level, estimatedMs, reasons });
      }
      out.push({ start, end, level: "cached", estimatedMs: 0, reasons });
      cursor = end;
    }
    if (interval.end - cursor > 1e-6) {
      out.push({ start: cursor, end: interval.end, level, estimatedMs, reasons });
    }
  }
  return mergeAdjacent(out);
}

function mergeAdjacent(segments: RenderStatusSegment[]): RenderStatusSegment[] {
  const out: RenderStatusSegment[] = [];
  for (const segment of segments) {
    const last = out[out.length - 1];
    if (
      last &&
      last.level === segment.level &&
      Math.abs(last.end - segment.start) < 1e-6 &&
      (segment.level === "none" || segment.level === "cached" || last.estimatedMs === segment.estimatedMs)
    ) {
      out[out.length - 1] = {
        ...last,
        end: segment.end,
        reasons: segment.reasons.length ? [...new Set([...last.reasons, ...segment.reasons])] : last.reasons,
      };
    } else {
      out.push(segment);
    }
  }
  return out;
}

/** Running mean of live preview frame cost, bucketed by timeline position. */
export class PlaybackFrameStats {
  private readonly buckets = new Map<number, { mean: number; samples: number }>();

  constructor(
    private readonly bucketSeconds = 0.5,
    private readonly minSamples = 4,
  ) {}

  get size(): number {
    return this.buckets.size;
  }

  record(time: number, ms: number): void {
    if (!Number.isFinite(time) || !Number.isFinite(ms) || ms < 0) return;
    const key = Math.floor(time / this.bucketSeconds);
    const bucket = this.buckets.get(key) ?? { mean: 0, samples: 0 };
    const samples = Math.min(bucket.samples + 1, 24);
    bucket.mean += (ms - bucket.mean) / samples;
    bucket.samples = samples;
    this.buckets.set(key, bucket);
  }

  /** Mean over the range's buckets that have enough samples, else undefined. */
  mean(range: TimeRange): number | undefined {
    const first = Math.floor(range.start / this.bucketSeconds);
    const last = Math.floor((range.end - 1e-9) / this.bucketSeconds);
    let sum = 0;
    let n = 0;
    for (let key = first; key <= last; key++) {
      const bucket = this.buckets.get(key);
      if (bucket && bucket.samples >= this.minSamples) {
        sum += bucket.mean;
        n++;
      }
    }
    return n > 0 ? sum / n : undefined;
  }

  /** Measurements for edited ranges are stale: forget them. */
  invalidate(ranges: readonly TimeRange[]): void {
    for (const range of ranges) {
      const first = Math.floor(range.start / this.bucketSeconds);
      const last = Math.floor((range.end - 1e-9) / this.bucketSeconds);
      for (let key = first; key <= last; key++) this.buckets.delete(key);
    }
  }

  clear(): void {
    this.buckets.clear();
  }
}
