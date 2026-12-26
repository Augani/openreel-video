import type { Project } from "@openreel/core/types/project";

export const OVERLAY_KINDS = ["text", "shape", "svg", "sticker", "motion", "subtitle"] as const;
type Kind = (typeof OVERLAY_KINDS)[number];

export interface OverlayFilter {
  kind?: Kind;
  overlayId?: string;
  trackId?: string;
  visibleOnly?: boolean;
  timeSec?: number;
  fromSec?: number;
  toSec?: number;
  offset?: number;
  limit?: number;
}

interface TimedItem {
  readonly id: string;
  readonly startTime: number;
  readonly duration?: number;
  readonly endTime?: number;
  readonly trackId?: string;
  readonly captionTrackId?: string;
  readonly hidden?: boolean;
}

interface OverlayTiming {
  id: string;
  trackId?: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  hidden?: boolean;
}

// Keep long credit rolls from filling the model's context. An explicit lookup
// by ID returns the original text so an editor can read it before replacing it.
function textView(text: string, full: boolean) {
  if (full || text.length <= 1024) return { text };
  const end = /[\uD800-\uDBFF]/.test(text[1023]) ? 1023 : 1024;
  return { text: text.slice(0, end), textTruncated: true };
}

/**
 * Match the active sequence and half-open intervals used by inspect_frames.
 * Page across collections in a fixed order, keeping project order within each.
 * Only materialize the requested page, never pass source URLs, SVG or keyframes.
 */
export function listOverlays(project: Project, filter: OverlayFilter = {}) {
  const { offset = 0, limit = 50, timeSec, fromSec, toSec } = filter;
  if (!Number.isInteger(offset) || !Number.isInteger(limit)) throw new Error("Use whole values for offset and limit");
  if (timeSec !== undefined && (fromSec !== undefined || toSec !== undefined)) {
    throw new Error("Choose timeSec or a fromSec/toSec range");
  }
  if (toSec !== undefined && toSec <= (fromSec ?? 0)) throw new Error("toSec must follow fromSec");

  const visible = new Set(project.timeline.tracks.filter(t => !t.hidden).map(t => t.id));
  const fullText = filter.overlayId !== undefined;
  let matched = 0;
  let nextOffset: number | undefined;

  function collect<T extends TimedItem, V>(kind: Kind, items: readonly T[] | undefined, details: (item: T) => V) {
    const result: (OverlayTiming & V)[] = [];
    if (!items || nextOffset !== undefined || (filter.kind && filter.kind !== kind)) return result;
    for (const item of items) {
      if (filter.overlayId && item.id !== filter.overlayId) continue;
      const trackId = item.trackId ?? item.captionTrackId;
      if (filter.trackId && trackId !== filter.trackId) continue;
      const startSec = item.startTime;
      const endSec = item.endTime ?? startSec + (item.duration ?? 0);
      if (timeSec !== undefined && (startSec > timeSec || endSec <= timeSec)) continue;
      if (fromSec !== undefined && endSec <= fromSec) continue;
      if (toSec !== undefined && startSec >= toSec) continue;
      const hidden = kind === "subtitle" ? item.hidden : !trackId || !visible.has(trackId);
      if (filter.visibleOnly && hidden) continue;
      if (matched++ < offset) continue;
      if (matched > offset + limit) {
        nextOffset = offset + limit;
        break;
      }
      result.push({
        id: item.id, trackId, startSec, endSec, durationSec: item.duration ?? endSec - startSec,
        ...(hidden && { hidden: true }), ...details(item),
      });
    }
    return result;
  }

  return {
    textClips: collect("text", project.textClips, item => textView(item.text, fullText)),
    shapeClips: collect("shape", project.shapeClips, item => ({ shapeType: item.shapeType })),
    svgClips: collect("svg", project.svgClips, () => ({})),
    stickerClips: collect("sticker", project.stickerClips, item => ({ type: item.type, name: item.name })),
    motionInstances: collect("motion", project.motionInstances, item => ({ compositionId: item.compositionId, name: item.name })),
    subtitles: collect("subtitle", project.timeline.subtitles, item => ({
      ...textView(item.text, fullText), language: item.language, speaker: item.speaker,
    })),
    nextOffset,
  };
}
