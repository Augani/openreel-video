import { isSurroundLayout } from "@openreel/core/audio/surround";
import type { Project } from "@openreel/core/types/project";
import type { AutomationPoint } from "@openreel/core/types/timeline";
import {
  editArray, editEnum, editId, editNumber, editObject, editTime, validateEditJSON,
} from "@openreel/core/editing/safe-json";

const maxPoints = 2000;
export const clipAutomationSchema = editObject({
  clipId: editId,
  lane: editEnum(["volume", "pan"]),
  mode: editEnum(["replace", "merge"]),
  points: editArray(editObject({ time: editTime, value: editNumber(-1, 4) }, ["time", "value"]), maxPoints),
}, ["clipId", "points"]);

/** Resolve one immutable plan against the current draft before making a single undoable edit. */
export function planClipAutomation(raw: Record<string, unknown>, project: Project) {
  // executeTool can resolve these convenience references to a stable id.
  const { clipIndex: _index, trackIndex: _track, atSec: _time, ...args } = raw;
  validateEditJSON(args, clipAutomationSchema);
  const lane = args.lane === "pan" ? "pan" : "volume";
  const points = args.points as AutomationPoint[];
  let clip;
  for (const track of project.timeline.tracks) {
    clip = track.clips.find(item => item.id === args.clipId);
    if (clip) break;
  }
  if (!clip) throw new Error("Clip not found");
  if (lane === "pan" && points.length && isSurroundLayout(project.settings)) {
    throw new Error("Stereo pan automation is inactive in 5.1 projects. Use the Surround pan inspector.");
  }
  const merge = args.mode === "merge";
  if (merge && !points.length) throw new Error("Provide points to merge, or replace with [] to clear");
  const byTime = new Map<number, number>();
  if (merge) {
    for (const point of clip.automation?.[lane] ?? []) byTime.set(point.time, point.value);
  }
  for (const { time, value } of points) {
    if (time > clip.duration) throw new Error(`Use clip-local seconds between 0 and ${clip.duration}`);
    if (lane === "pan" && (value < -1 || value > 1)) throw new Error("Pan must be between -1 and 1");
    if (lane === "volume" && value < 0) throw new Error("Volume must be between 0 and 4");
    byTime.set(time, value);
  }
  if (byTime.size > maxPoints) throw new Error(`An agent lane can contain at most ${maxPoints} points`);
  return {
    clipId: clip.id,
    lane,
    points: byTime.size
      ? Array.from(byTime, ([time, value]) => ({ time, value })).sort((a, b) => a.time - b.time)
      : null,
  };
}
