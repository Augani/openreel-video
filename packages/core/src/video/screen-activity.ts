import { MAX_ZOOM_POINTS, type ZoomPoint } from "./auto-zoom";

export interface ScreenPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface ScreenActivity extends ZoomPoint { weight: number; arrival?: boolean }

const FULL_FRAME = { x: 0, y: 0, width: 1, height: 1 };

function delta(a: Uint8ClampedArray, b: Uint8ClampedArray, i: number): number {
  return Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
}

function brightness(data: Uint8ClampedArray, i: number) {
  return (2 * data[i] + 3 * data[i + 1] + data[i + 2]) / 6;
}

/**
 * Find compact, settled changes such as a button highlight or a cursor coming
 * to rest. Looking ahead one sample discounts movement across the picture.
 * The inputs are downscaled video frames. No desktop input events are needed.
 */
export function screenActivity(
  before: ScreenPixels,
  current: ScreenPixels,
  next: ScreenPixels,
  time: number,
  crop = FULL_FRAME,
  prior?: ScreenPixels | null,
): ScreenActivity | null {
  const { width, height, data } = current;
  if ([before, current, next].some(f => f.width !== width || f.height !== height || f.data.length !== width * height * 4)) return null;
  const x0 = Math.max(0, Math.round(width * crop.x));
  const y0 = Math.max(0, Math.round(height * crop.y));
  const x1 = Math.min(width, Math.round(width * (crop.x + crop.width)));
  const y1 = Math.min(height, Math.round(height * (crop.y + crop.height)));
  const area = (x1 - x0) * (y1 - y0);
  if (x1 <= x0 || y1 <= y0 || area < 64) return null;
  const size = Math.max(4, Math.ceil(Math.max(x1 - x0, y1 - y0) / 24));
  const cols = Math.ceil((x1 - x0) / size) + 2;
  const rows = Math.ceil((y1 - y0) / size) + 2;
  const mass = new Float64Array(rows * cols);
  const xs = new Float64Array(rows * cols), ys = new Float64Array(rows * cols);
  let changed = 0, steady = 0, total = 0;
  let restored = 0, restoredX = 0, restoredY = 0;
  const earlier = prior?.width === width && prior.height === height ? prior.data : null;
  for (let y = y0; y < y1; y++) {
    const offset = (1 + Math.floor((y - y0) / size)) * cols + 1;
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const contrast = delta(before.data, data, i);
      if (contrast < 34) continue;
      if (++changed > area * 0.12) return null; // Cuts and large transitions.
      if (delta(data, next.data, i) > Math.max(25, contrast / 3)) continue;
      steady++;
      // When a cursor moves, the pixels it just covered return to their
      // earlier colour. Omit that patch so we land on the new position.
      if (earlier && delta(earlier, data, i) < 22 && delta(earlier, before.data, i) >= 34) {
        restored++;
        restoredX += x;
        restoredY += y;
        continue;
      }
      // Prefer newly visible edges to the patch a pointer just vacated.
      const light = brightness(data, i);
      const edge = Math.max(
        x > x0 ? Math.abs(light - brightness(data, i - 4)) : 0,
        x + 1 < x1 ? Math.abs(light - brightness(data, i + 4)) : 0,
        y > y0 ? Math.abs(light - brightness(data, i - width * 4)) : 0,
        y + 1 < y1 ? Math.abs(light - brightness(data, i + width * 4)) : 0,
      );
      const weight = (0.5 + contrast / 255) * (1 + edge / 42);
      const tile = offset + Math.floor((x - x0) / size);
      mass[tile] += weight;
      xs[tile] += weight * (x + 0.5);
      ys[tile] += weight * (y + 0.5);
      total += weight;
    }
  }
  if (steady - restored < Math.max(4, area / 32000) || steady < changed * 0.38) return null;
  let peak = 0, cx = 0, cy = 0;
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < cols - 1; x++) {
      let sum = 0, sx = 0, sy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const index = (y + dy) * cols + x + dx;
          sum += mass[index];
          sx += xs[index];
          sy += ys[index];
        }
      }
      if (sum > peak) {
        peak = sum;
        cx = sx / sum;
        cy = sy / sum;
      }
    }
  }
  // Scrolling a page, camera movement and noise spread across many tiles.
  if (peak < total * 0.52) return null;
  // A cursor covers about as many pixels as it reveals, including on the
  // last few pixels of a slow approach. Prefer that to a simultaneous
  // status text update elsewhere in the frame.
  const arrival = restored >= 4 && restored <= Math.max(96, area * 0.0008) &&
    Math.hypot(cx - restoredX / restored, cy - restoredY / restored) > Math.max(1, size * 0.12);
  const added = steady - restored;
  const similarity = arrival ? Math.min(added, restored) / Math.max(added, restored) : 0;
  const weight = Math.sqrt(peak) * (peak / total) * (1 + 2 * similarity);
  return { time, x: cx / width, y: cy / height, weight, arrival };
}

/** Collapse a burst to its strongest change and avoid repeated zooms on a blinking caret. */
export function selectZoomPoints(activity: readonly ScreenActivity[]): ZoomPoint[] {
  const bursts: ScreenActivity[] = [];
  for (const point of [...activity].sort((a, b) =>
    Number(!!b.arrival) - Number(!!a.arrival) || b.weight - a.weight || a.time - b.time)) {
    if (!bursts.some(p => Math.abs(p.time - point.time) < (p.arrival && !point.arrival ? 1.3 : 0.85))) {
      bursts.push(point);
    }
  }
  // A save or sync indicator may light up after each interaction, then change
  // again on its own. Learn such locations from two distinct stops elsewhere.
  const incidental = new Map<ScreenActivity, ScreenActivity>();
  for (const stop of bursts) {
    if (!stop.arrival) continue;
    for (const change of activity) {
      if (Math.abs(stop.time - change.time) <= 0.5 && Math.hypot(stop.x - change.x, stop.y - change.y) > 0.12)
        incidental.set(change, stop);
    }
  }
  function repeatsElsewhere(point: ScreenActivity) {
    let first: ScreenActivity | undefined;
    for (const [change, stop] of incidental) {
      if (Math.hypot(change.x - point.x, change.y - point.y) >= 0.025) continue;
      if (first && first !== stop) return true;
      first = stop;
    }
    return false;
  }
  // Once a burst has a winner, never bring a discarded tooltip back when
  // combining consecutive stops in the same place. A return trip is valid.
  const selected: ScreenActivity[] = [];
  for (const point of bursts.sort((a, b) => a.time - b.time)) {
    if (!point.arrival && repeatsElsewhere(point)) continue;
    const prev = selected.at(-1);
    if (prev) {
      const distance = Math.hypot(prev.x - point.x, prev.y - point.y);
      const gap = point.time - prev.time;
      if ((distance < 0.12 && gap < 4) || (!point.arrival && distance < 0.025 && gap < 12)) {
        if (point.weight > prev.weight && (point.arrival || !prev.arrival)) selected[selected.length - 1] = point;
        continue;
      }
    }
    selected.push(point);
  }
  return selected.sort((a, b) => b.weight - a.weight).slice(0, MAX_ZOOM_POINTS)
    .sort((a, b) => a.time - b.time).map(({ time, x, y }) => ({ time, x, y }));
}
