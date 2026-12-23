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
  readonly processing: boolean;
  readonly estimatedMs: number;
  readonly reasons: string[];
}

interface Work {
  readonly costs: number[];
  readonly reasons: string[];
  readonly visualClip?: boolean;
}

/** Keep individual terms so their addition order (including rounding) is unchanged. */
function clipWork(clip: Clip, pixelScale: number, maskFeathers?: number[]): Work {
  const costs = [2];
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
    // Measured: dense optical flow plus warp is the heaviest per-frame cost in the editor; the render
    // (Sequence > Render In to Out) caches it, after which the segment is green.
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
  return { costs, reasons, visualClip: true };
}

interface OrderedWork extends Work {
  readonly order: number;
}

interface Change {
  starts: OrderedWork[];
  ends: OrderedWork[];
}

/**
 * Walk the timeline once in time order. Resolve each transition and price
 * each effect once, then only combine the layers visible between two cuts.
 * Retain silent boundaries too, since measured costs are queried per interval.
 */
function planIntervals(project: Project, duration: number) {
  const scale = Math.max(0.1, (project.settings.width * project.settings.height) / REFERENCE_PIXELS);
  const changes = new Map<number, Change>();
  const at = (time: number) => {
    const t = Math.max(0, Math.min(duration, time));
    let change = changes.get(t);
    if (!change) {
      change = { starts: [], ends: [] };
      changes.set(t, change);
    }
    return change;
  };
  at(0);
  at(duration);
  let order = 0;
  const add = (start: number, end: number, work?: Work) => {
    const from = at(Number.isNaN(start) ? 0 : start);
    const to = at(Number.isNaN(end) ? duration : end);
    if (!work || from === to || end <= start) return;
    const item = { ...work, order: order++ };
    from.starts.push(item);
    to.ends.push(item);
  };

  // Index backwards to retain the first occurrence of a duplicate ID.
  const media = new Map<string, string>();
  const items = project.mediaLibrary.items;
  for (let i = items.length - 1; i >= 0; i--) media.set(items[i].id, items[i].type);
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
      if (track.transitions?.length && !clips.has(clip.id)) clips.set(clip.id, clip);
      const audio = media.get(clip.mediaId) === "audio" && !clip.mediaId.startsWith("compound:");
      add(clip.startTime, clip.startTime + clip.duration,
        audio ? undefined : clipWork(clip, scale, maskFeathers.get(clip.id)));
    }
    for (const transition of track.transitions ?? []) {
      const a = clips.get(transition.clipAId);
      if (!a) continue;
      const b = transition.clipBId ? clips.get(transition.clipBId) : undefined;
      const d = Math.max(0, transition.duration);
      if (Number.isNaN(d)) continue;
      const cut = transition.edge === "in" ? a.startTime : b?.startTime ?? a.startTime + a.duration;
      if (Number.isNaN(cut)) continue;
      add(cut - d, cut + d, { costs: [5 * scale], reasons: ["transition"] });
    }
  }
  for (const layer of project.adjustmentLayers ?? []) {
    add(layer.startTime, layer.startTime + layer.duration, layer.enabled ? {
      costs: [2, ...layer.effects.map(effect => estimateEffectMs(effect) * scale)],
      reasons: layer.effects.map(effect => `adjustment ${effect.type}`),
    } : undefined);
  }
  for (const instance of project.motionInstances ?? []) {
    add(instance.startTime, instance.startTime + instance.duration,
      { costs: [8 * scale], reasons: ["motion graphics"] });
  }
  for (const particle of project.particleEffects ?? []) {
    add(particle.startTime, particle.startTime + particle.duration,
      particle.enabled ? { costs: [6], reasons: ["particles"] } : undefined);
  }
  for (const nested of project.nestedInstances ?? []) {
    add(nested.startTime, nested.startTime + nested.duration,
      { costs: [6 * scale], reasons: ["nested sequence"] });
  }

  const bounds = Array.from(changes.keys()).sort((a, b) => a - b);
  const active = new Set<OrderedWork>();
  function advance(start: number): IntervalCost {
    const change = changes.get(start)!;
    for (const item of change.ends) active.delete(item);
    for (const item of change.starts) active.add(item);
    let estimatedMs = 0;
    let layers = 0;
    let processing = false;
    const reasons = new Set<string>();
    // Report reasons in project order, even for unsorted or overlapping clips.
    const ordered = active.size > 1 ? [...active].sort((a, b) => a.order - b.order) : active;
    for (const item of ordered) {
      if (item.visualClip) layers++;
      if (!item.visualClip || item.reasons.length) processing = true;
      for (const cost of item.costs) estimatedMs += cost;
      for (const reason of item.reasons) reasons.add(reason);
    }
    if (layers >= 2) {
      processing = true;
      estimatedMs += (layers - 1) * 1.5 * scale;
      reasons.add("multi-layer composite");
    }
    return { processing, estimatedMs, reasons: [...reasons] };
  }
  return { bounds, advance };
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
  const { bounds, advance } = planIntervals(project, duration);
  const cachedTimeRanges = normalizeRanges(
    options.cachedRuns.map((run) => ({ start: run.start / fps, end: (run.end + 1) / fps })),
  );
  const out: RenderStatusSegment[] = [];

  let firstRun = 0;
  for (let i = 0; i + 1 < bounds.length; i++) {
    const interval = { start: bounds[i], end: bounds[i + 1] };
    const cost = advance(interval.start);
    if (interval.end - interval.start < 1e-6) continue;
    if (!cost.processing) {
      out.push({ ...interval, level: "none", estimatedMs: 0, reasons: [] });
      continue;
    }
    const measured = options.measuredMs?.(interval);
    const level = classifyCost(cost.estimatedMs, measured, fps, options.heavyFraction);
    const span = framesInRange(interval, fps);
    const frameCount = span ? span.end - span.start + 1 : 0;
    // A segment is green only over frames that are actually cached.
    const cachedHere: TimeRange[] = [];
    // Runs are sorted and disjoint. Past runs can never intersect a later interval.
    while (firstRun < cachedTimeRanges.length && cachedTimeRanges[firstRun].end <= interval.start) firstRun++;
    for (let j = firstRun; j < cachedTimeRanges.length; j++) {
      const run = cachedTimeRanges[j];
      if (run.start >= interval.end) break;
      const start = Math.max(run.start, interval.start);
      const end = Math.min(run.end, interval.end);
      if (end > start) cachedHere.push({ start, end });
    }
    if (frameCount === 0 || cachedHere.length === 0) {
      out.push({ ...interval, level, estimatedMs: cost.estimatedMs, reasons: cost.reasons });
      continue;
    }
    let cursor = interval.start;
    for (const piece of cachedHere) {
      const start = Math.max(piece.start, interval.start);
      if (start - cursor > 1e-6) {
        out.push({ start: cursor, end: start, level, estimatedMs: cost.estimatedMs, reasons: cost.reasons });
      }
      out.push({ start, end: piece.end, level: "cached", estimatedMs: 0, reasons: cost.reasons });
      cursor = piece.end;
    }
    if (interval.end - cursor > 1e-6) {
      out.push({ start: cursor, end: interval.end, level, estimatedMs: cost.estimatedMs, reasons: cost.reasons });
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
        reasons: Array.from(new Set([...last.reasons, ...segment.reasons])),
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
