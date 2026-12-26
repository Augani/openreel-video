import { interpretedDisplaySize, type Clip, type MediaItem, type Project } from "@openreel/core";
import {
  buildAutoZoomKeys, isAutoZoomKey, validateZoomPlan, type AutoZoomPlan, type ZoomGeometry, type ZoomPoint,
} from "@openreel/core/video/auto-zoom";
import { screenActivity, selectZoomPoints, type ScreenActivity, type ScreenPixels } from "@openreel/core/video/screen-activity";
import { useProjectStore } from "../stores/project-store";
import { EditingSession } from "./agent/editing-session";
import { assertEditable, replaceTarget } from "./motion-tracking-edit";
import { createMotionTrackingSource, motionTrackingSourceSignature } from "./motion-tracking-source";

const MAX_SAMPLES = 1800;

function target(project: Project, id: string) {
  const track = project.timeline.tracks.find(t => t.clips.some(c => c.id === id));
  const clip = track?.clips.find(c => c.id === id);
  const media = project.mediaLibrary.items.find(m => m.id === clip?.mediaId);
  if (!clip || !track || track.type === "audio" || media?.type !== "video")
    throw new Error("Select a video clip for Auto Zoom.");
  return { clip, media };
}

export function readAutoZoom(clip: Clip): AutoZoomPlan | null {
  const plan = clip.metadata?.autoZoom as AutoZoomPlan | undefined;
  if (!plan || !clip.keyframes.some(isAutoZoomKey)) return null;
  try {
    validateZoomPlan(plan, clip.duration);
    return plan;
  } catch {
    // Trims can remove part of a plan. Its ordinary keyframes are still editable.
    return null;
  }
}

const liveProject = () => useProjectStore.getState().project;

function openSource(id: string, signal: AbortSignal, currentProject = liveProject) {
  const project = currentProject();
  const { media, clip } = target(project, id);
  const { width, height } = media.metadata;
  const source = createMotionTrackingSource(id, { x: 0, y: 0, width, height }, signal, undefined, 0.5, currentProject);
  return { source, clip, blob: new WeakRef(media.blob!), projectId: project.id };
}

export interface ZoomAnalysis {
  points: ZoomPoint[];
  samples: number;
  clipStart: number;
  assertCurrent: () => void;
}

/** One bounded, isolated decoder. Sample in source order even for reversed clips. */
export async function findZoomPoints(
  id: string,
  signal: AbortSignal,
  onProgress?: (value: number) => void,
  currentProject = liveProject,
): Promise<ZoomAnalysis> {
  const { source, clip, blob, projectId } = openSource(id, signal, currentProject);
  try {
    const { frameRate, lastFrame, signature } = source;
    const crop = clip.transform.crop;
    const samples = Math.min(lastFrame + 1, MAX_SAMPLES, Math.max(3, Math.ceil(clip.duration * 8) + 1));
    if (samples < 3) throw new Error("Choose a clip at least three frames long.");
    const changes: ScreenActivity[] = [];
    let prior: ScreenPixels | null = null, before: ScreenPixels | null = null, current: ScreenPixels | null = null;
    let time = 0, decoded = 0;
    let lastYield = performance.now();
    for (let n = 0; n < samples; n++) {
      if (performance.now() - lastYield > 50) {
        onProgress?.(n / samples);
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
      const index = Math.round(n * lastFrame / (samples - 1));
      const frame = clip.reversed ? lastFrame - index : index;
      const next = await source.readOptionalFrame(frame);
      if (!next) {
        // Never treat two pictures either side of a gap as one interaction.
        prior = before = current = null;
        continue;
      }
      decoded++;
      if (before && current) {
        // Detect a cursor landing in recording order. The timestamp is already
        // mapped back to the clip's timeline even for reversed footage.
        const hit = screenActivity(before, current, next, time, crop, prior);
        if (hit) changes.push(hit);
      }
      prior = before;
      before = current;
      current = next;
      time = frame / frameRate;
    }
    source.assertCurrent();
    if (decoded < 3) throw new Error("Could not read enough frames for Auto Zoom.");
    // A plan is only valid for the source, crop and timing it was analysed on.
    const assertCurrent = () => {
      const project = currentProject();
      const now = target(project, id);
      if (project.id !== projectId || now.media.blob !== blob.deref() || now.clip.startTime !== clip.startTime ||
          motionTrackingSourceSignature(project, now.clip, now.media) !== signature ||
          JSON.stringify(now.clip.transform.crop) !== JSON.stringify(crop))
        throw new Error("The clip changed. Scan it again before applying zooms.");
    };
    assertCurrent();
    onProgress?.(1);
    return { points: selectZoomPoints(changes), samples: decoded, assertCurrent, clipStart: clip.startTime };
  } finally {
    source.dispose();
  }
}

/** Preview just one selected target without seeking the live Program monitor. */
export async function readZoomFrame(id: string, time: number, signal: AbortSignal): Promise<ScreenPixels> {
  const { source } = openSource(id, signal);
  try {
    const frame = await source.readFrame(Math.min(source.lastFrame, Math.round(time * source.frameRate)));
    if (!frame) throw new Error("Could not preview this frame.");
    return frame;
  } finally {
    source.dispose();
  }
}

export function autoZoomGeometry(media: MediaItem, settings: Project["settings"]): ZoomGeometry {
  const display = interpretedDisplaySize(media);
  return {
    sourceWidth: display.width, sourceHeight: display.height, width: settings.width, height: settings.height,
    frameRate: settings.frameRate, pixelAspectRatio: settings.pixelAspectRatio,
  };
}

// Only the owner of the draft can commit it. A chat turn may be rejected after
// the user inspects these frames or makes other changes in the live editor.
export function stageAutoZoom(session: EditingSession, id: string, plan: AutoZoomPlan | null, analysis?: ZoomAnalysis | null) {
  analysis?.assertCurrent();
  const project = session.getProject();
  const { clip, media } = target(project, id);
  assertEditable(project, clip);
  const metadata = { ...clip.metadata };
  const keyframes = plan
    ? buildAutoZoomKeys(clip, autoZoomGeometry(media, project.settings), plan)
    : clip.keyframes.filter(key => !isAutoZoomKey(key));
  if (plan) metadata.autoZoom = structuredClone(plan);
  else {
    if (keyframes.length === clip.keyframes.length && !metadata.autoZoom) return { points: 0, keyframes: 0 };
    delete metadata.autoZoom;
  }
  session.replaceDraft(replaceTarget(project, id, { keyframes, metadata }));
  return { points: plan?.points.length ?? 0, keyframes: keyframes.filter(isAutoZoomKey).length };
}

// Inspector and desktop MCP operations each make a single undo step.
export async function commitAutoZoom(id: string, plan: AutoZoomPlan | null, analysis?: ZoomAnalysis | null) {
  const session = new EditingSession();
  const transaction = session.beginTransaction();
  const result = stageAutoZoom(session, id, plan, analysis);
  await session.commitTransaction(transaction, plan ? "Apply Auto Zoom" : "Remove Auto Zoom");
  return result;
}
