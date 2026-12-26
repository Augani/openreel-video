import { type AutomationPoint, volumeToDb } from "@openreel/core";
import { dbToFraction } from "./clip-gain-geometry";

/**
 * One SVG path for all visible handles. Thin only the dots on screen, never
 * the gain curve or the hit targets. Index every point in an eight-pixel column.
 */
export function denseGainHandles(
  points: readonly AutomationPoint[],
  duration: number,
  width: number,
  height: number,
) {
  if (points.length <= 256 || duration <= 0 || width <= 24) return;
  const columns = new Map<number, number[]>();
  const drawn = new Set<number>();
  const stride = Math.ceil(height / 2) + 1;
  const xs = new Float64Array(points.length);
  const ys = new Float64Array(points.length);
  let path = "";
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    const x = Math.max(5, Math.min(width - 5, width * point.time / duration));
    const y = dbToFraction(volumeToDb(point.value)) * height;
    xs[index] = x;
    ys[index] = y;
    const column = Math.floor(x / 8);
    const indices = columns.get(column);
    if (indices) indices.push(index);
    else columns.set(column, [index]);
    const cell = Math.round(x / 2) * stride + Math.round(y / 2);
    if (drawn.has(cell)) continue;
    drawn.add(cell);
    path += `M${x.toFixed(2)} ${y.toFixed(2)}h.01`;
  }
  function nearest(x: number, y: number): number | undefined {
    const column = Math.floor(x / 8);
    let closest: number | undefined;
    let distance = 8 * 8;
    for (let i = column - 1; i <= column + 1; i++) {
      const indices = columns.get(i);
      if (!indices) continue;
      for (const index of indices) {
        const d = (xs[index] - x) ** 2 + (ys[index] - y) ** 2;
        if (d <= distance) {
          distance = d;
          closest = index;
        }
      }
    }
    return closest;
  }
  return { path, nearest };
}
