import type { RenderStatusSegment } from "@openreel/core";
import { editNumber, editObject, validateEditJSON } from "@openreel/core/editing/safe-json";

const seconds = editNumber(0, Number.MAX_SAFE_INTEGER);
export const renderStatusPageSchema = editObject({
  fromSec: seconds,
  toSec: seconds,
  offset: editNumber(0, Number.MAX_SAFE_INTEGER),
  limit: editNumber(1, 100),
});

export function parseRenderStatusPage(args: Record<string, unknown>) {
  validateEditJSON(args, renderStatusPageSchema);
  const from = Number(args.fromSec ?? 0);
  const to = Number(args.toSec ?? Infinity);
  const offset = Number(args.offset ?? 0);
  const limit = Number(args.limit ?? 50);
  if (to <= from) throw new Error("toSec must be greater than fromSec");
  if (!Number.isInteger(offset) || !Number.isInteger(limit)) throw new Error("offset and limit must be integers");
  return { from, to, offset, limit };
}

type Range = Pick<RenderStatusSegment, "start" | "end" | "level" | "reasons">;

/** Count every match but allocate only the requested page. Segment times stay in sequence coordinates. */
export function pageRenderStatus(
  ranges: readonly Range[],
  { from, to, offset, limit }: ReturnType<typeof parseRenderStatusPage>,
) {
  const segments: Range[] = [];
  let total = 0;
  for (const { start, end, level, reasons } of ranges) {
    if (start >= to) break;
    if (level === "none" || end <= from) continue;
    if (total >= offset && segments.length < limit) segments.push({ start, end, level, reasons });
    total++;
  }
  return { segments, total, offset, limit, nextOffset: offset + limit < total ? offset + limit : null };
}
