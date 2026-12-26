import type { AutomationPoint } from "../types/timeline";

/** Sample a sorted, sanitized clip lane. The inspector also needs the neighboring keys. */
export function sampleClipAutomation(points: readonly AutomationPoint[], time: number, base: number) {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid].time < time) low = mid + 1;
    else high = mid;
  }
  const next = points[low];
  const previous = points[low - 1];
  const from = previous?.value ?? base;
  const start = previous?.time ?? 0;
  if (!next) return { value: from, nextIndex: low };
  if (next.time === time || next.time <= start) return { value: next.value, nextIndex: low };
  const fraction = Math.max(0, (time - start) / (next.time - start));
  return { value: from + (next.value - from) * fraction, nextIndex: low };
}
