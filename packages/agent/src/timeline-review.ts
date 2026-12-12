import { getTimelineItemCapabilities, getTimelineItems } from "@openreel/core/timeline/timeline-items";
import { calculateProjectDuration } from "@openreel/core/timeline/project-duration";
import type { Project } from "@openreel/core/types/project";

interface Finding {
  reason: "picture-gap" | "short-clip" | "missing-source" | "overlapping-captions";
  start: number;
  end: number;
  ids: string[];
  inspectAt: number;
}

/** Conservative edit checks. Overlapping picture tracks are a union, so
 * an insert covering a gap in the main footage suppresses that finding. */
export function reviewTimeline(project: Project, threshold: number, offset: number) {
  const fps = project.settings.frameRate;
  const duration = calculateProjectDuration(project);
  const visible = new Set(project.timeline.tracks.filter(t => !t.hidden).map(t => t.id));
  const findings: Finding[] = [];
  function flag(reason: Finding["reason"], start: number, end: number, ...ids: string[]) {
    findings.push({ reason, start, end, ids, inspectAt: (start + end) / 2 });
  }
  let covered = 0;
  let last: string | undefined;
  const gap = (next: number, right?: string) => {
    if ((next - covered) * fps >= 1 - 1e-6) {
      flag("picture-gap", covered, next, ...[last, right].filter((id): id is string => !!id));
    }
  };
  for (const entry of getTimelineItems(project)) {
    if (!visible.has(entry.trackId) || entry.kind === "adjustment") continue;
    const end = entry.startTime + entry.duration;
    if (entry.kind === "media") {
      if (!entry.compoundCapabilities && (!entry.mediaItem || entry.mediaItem.isPlaceholder)) {
        flag("missing-source", entry.startTime, end, entry.id);
        continue;
      }
      if (entry.item.metadata?.sourceMonitorComponent === "audio" || !getTimelineItemCapabilities(entry).visual) continue;
      if (entry.duration * fps <= threshold + 1e-6) flag("short-clip", entry.startTime, end, entry.id);
    }
    gap(entry.startTime, entry.id);
    if (end > covered) {
      covered = end;
      last = entry.id;
    }
  }
  if (last) gap(duration);
  const captions = project.timeline.subtitles.filter(c => !c.hidden).sort((a,b) => a.startTime - b.startTime);
  let previous: typeof captions[number] | undefined;
  for (const cue of captions) {
    if (previous && previous.endTime > cue.startTime + 1e-6) {
      flag("overlapping-captions", cue.startTime, Math.min(previous.endTime, cue.endTime), previous.id, cue.id);
    }
    if (!previous || cue.endTime > previous.endTime) previous = cue;
  }
  findings.sort((a, b) => a.start - b.start);
  return {
    duration, fps, hasPicture: !!last, total: findings.length, offset,
    findings: findings.slice(offset, offset + 50),
  };
}
