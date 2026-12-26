import type { Clip, Keyframe, Transform } from "../types/timeline";
import { resolveCanvasFitDimensions } from "./canvas-fit";

/** Clip-local seconds and a normalized point in the uncropped source. */
export interface ZoomPoint {
  time: number;
  x: number;
  y: number;
}

export interface AutoZoomPlan {
  points: ZoomPoint[];
  zoom: number;
  duration: number;
  easing: "ease-in-out" | "linear";
}

export interface ZoomGeometry {
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  pixelAspectRatio?: number;
  frameRate: number;
}

export const MAX_ZOOM_POINTS = 64;
export const DEFAULT_AUTO_ZOOM: AutoZoomPlan = {
  points: [],
  zoom: 1.8,
  duration: 2.4,
  easing: "ease-in-out",
};

const PREFIX = "auto-zoom:";
const CHANNELS = ["position.x", "position.y", "scale.x", "scale.y"] as const;
export const isAutoZoomKey = (key: Keyframe): boolean =>
  key.id.startsWith(PREFIX) && CHANNELS.some(name => key.property === name);

export function validateZoomPlan(plan: AutoZoomPlan, duration: number): void {
  if (!plan || !Array.isArray(plan.points) || !plan.points.length || plan.points.length > MAX_ZOOM_POINTS)
    throw new Error(`Choose between 1 and ${MAX_ZOOM_POINTS} zoom points.`);
  if (!Number.isFinite(plan.zoom) || plan.zoom < 1.1 || plan.zoom > 4)
    throw new Error("Choose a zoom between 1.1× and 4×.");
  if (!Number.isFinite(plan.duration) || plan.duration < 0.6 || plan.duration > 10)
    throw new Error("Choose a duration between 0.6 and 10 seconds.");
  if (plan.easing !== "ease-in-out" && plan.easing !== "linear")
    throw new Error("Choose smooth or linear motion.");
  for (const point of plan.points) {
    if (!point || ![point.time, point.x, point.y].every(Number.isFinite) || point.time < 0 ||
        point.time >= duration || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1)
      throw new Error("Place each zoom inside the clip and its picture.");
  }
}

// Work in the rotated axes of the source. Keep the previously visible interval
// covered during the move, including when the source already overfills the frame.
function placeAxis(point: number, anchor: number, size: number, base: number, extent: number, zoom: number): number {
  const a = -anchor * size, b = (1 - anchor) * size;
  const low = Math.min(a, b), high = Math.max(a, b);
  const left = Math.max(-extent, base + low);
  const right = Math.min(extent, base + high);
  if (left >= right) throw new Error("Move the clip into the frame before zooming.");
  const centered = (anchor - point) * size * zoom;
  return Math.max(right - high * zoom, Math.min(left - low * zoom, centered));
}

function zoomCamera(base: Transform, g: ZoomGeometry, point: ZoomPoint, zoom: number) {
  const par = g.pixelAspectRatio ?? 1;
  const width = g.width * par;
  const crop = base.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  if (![g.sourceWidth, g.sourceHeight, width, g.height, par, crop.width, crop.height].every(n => Number.isFinite(n) && n > 0) ||
      ![base.position.x, base.position.y, base.scale.x, base.scale.y, base.anchor.x, base.anchor.y, base.rotation].every(Number.isFinite) ||
      !base.scale.x || !base.scale.y)
    throw new Error("The picture needs a visible size before zooming.");
  const x = (point.x - crop.x) / crop.width, y = (point.y - crop.y) / crop.height;
  if (!(x >= -1e-6 && x <= 1 + 1e-6 && y >= -1e-6 && y <= 1 + 1e-6))
    throw new Error("Move the zoom point inside the crop.");
  const fit = resolveCanvasFitDimensions(base.fitMode, g.sourceWidth * crop.width, g.sourceHeight * crop.height, width, g.height);
  const radians = base.rotation * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  const dx = base.position.x * par, dy = base.position.y;
  const px = placeAxis(x, base.anchor.x, fit.width * base.scale.x, dx * c + dy * s,
    (width * Math.abs(c) + g.height * Math.abs(s)) / 2, zoom);
  const py = placeAxis(y, base.anchor.y, fit.height * base.scale.y, dy * c - dx * s,
    (width * Math.abs(s) + g.height * Math.abs(c)) / 2, zoom);
  return { px, py, c, s, par, width, fit };
}

export function zoomTransform(base: Transform, g: ZoomGeometry, point: ZoomPoint, zoom: number) {
  const { px, py, c, s, par } = zoomCamera(base, g, point, zoom);
  return {
    position: { x: (px * c - py * s) / par, y: px * s + py * c },
    scale: { x: base.scale.x * zoom, y: base.scale.y * zoom },
  };
}

/** Map all four output corners back onto the cropped source in the focus picker. */
export function zoomViewport(base: Transform, g: ZoomGeometry, point: ZoomPoint, zoom: number) {
  const { px, py, c, s, width, fit } = zoomCamera(base, g, point, zoom);
  const w = width / 2, h = g.height / 2;
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({
    x: base.anchor.x + (x * c + y * s - px) / (fit.width * base.scale.x * zoom),
    y: base.anchor.y + (y * c - x * s - py) / (fit.height * base.scale.y * zoom),
  }));
}

/** Nearby targets pan in one shot. Distant groups ease back to the exact starting transform. */
export function buildAutoZoomKeys(
  clip: Pick<Clip, "id" | "duration" | "keyframes" | "transform">,
  geometry: ZoomGeometry,
  plan: AutoZoomPlan,
): Keyframe[] {
  validateZoomPlan(plan, clip.duration);
  const kept = clip.keyframes.filter(key => !isAutoZoomKey(key));
  if (kept.some(key => /^(?:transform\.)?(?:position|scale|anchor|rotation|crop)(?:\.|$)/.test(key.property)))
    throw new Error("This clip already has motion keyframes. Use a separate clip or remove those keyframes first.");
  const fps = geometry.frameRate;
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(clip.duration) || clip.duration * fps < 3)
    throw new Error("Choose a clip at least three frames long.");
  const targets = [...plan.points].sort((a, b) => a.time - b.time);
  const last = Math.ceil(clip.duration * fps - 1e-8) - 1;
  const frame = (time: number) => Math.max(0, Math.min(last, Math.round(time * fps)));
  const half = Math.max(2, Math.round(plan.duration * fps / 2));
  const ramp = Math.max(1, Math.min(Math.round(0.45 * fps), Math.floor(half * 0.5)));
  const times = targets.map(point => frame(point.time));
  const poses = new Map<number, Pick<Transform, "position" | "scale">>();
  // A wide shot needs time to settle. If it would be shorter than one ramp,
  // stay in the same shot instead. Travel just ahead of the next action.
  const pans = times.map((time, i) => {
    if (i === 0) return null;
    const gap = time - times[i - 1];
    if (!gap) throw new Error("Use one zoom point per frame.");
    if (gap > 2 * half + ramp) return null;
    const a = targets[i - 1], b = targets[i];
    const distance = Math.min(1, Math.hypot(a.x - b.x, a.y - b.y));
    const span = Math.min(gap, Math.round(ramp * (1 + 0.6 * distance)));
    const end = time - Math.min(Math.round(0.2 * fps), Math.floor((gap - span) / 2));
    return { start: end - span, end };
  });
  for (let i = 0; i < times.length; i++) {
    const time = times[i], incoming = pans[i], outgoing = pans[i + 1];
    const pose = zoomTransform(clip.transform, geometry, targets[i], plan.zoom);
    const start = Math.max(0, time - half), end = Math.min(last, time + half);
    if (!incoming && start < time) poses.set(start, clip.transform);
    poses.set(incoming?.end ?? Math.min(time, start + ramp), pose);
    poses.set(outgoing?.start ?? Math.max(time, end - ramp), pose);
    if (!outgoing && end > time) poses.set(end, clip.transform);
  }
  const keys: Keyframe[] = [];
  for (const [index, pose] of poses) {
    const values = [pose.position.x, pose.position.y, pose.scale.x, pose.scale.y];
    CHANNELS.forEach((property, i) => keys.push({
      id: `${PREFIX}${clip.id}:${index}:${property}`,
      property, time: index / fps, value: values[i], easing: plan.easing,
    }));
  }
  return [...kept, ...keys];
}
