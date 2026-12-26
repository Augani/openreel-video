import type { AutoZoomBridge } from "@openreel/agent";
import type { EditingSession } from "./editing-session";
import type { ZoomAnalysis } from "../auto-zoom";
import { useProjectStore } from "../../stores/project-store";

export function createAutoZoomBridge(session?: EditingSession, signal?: AbortSignal): AutoZoomBridge {
  const currentProject = () => session ? session.getProject() : useProjectStore.getState().project;
  const checkSession = () => {
    if (signal?.aborted) throw new DOMException("Zoom scan cancelled", "AbortError");
    session?.assertCurrentProject();
  };
  const results = new Map<string, { clipId: string; analysis: ZoomAnalysis }>();
  const scans = new Map<string, Promise<ZoomAnalysis>>();
  return {
    async suggest(clipId) {
      const { findZoomPoints, readAutoZoom } = await import("../auto-zoom");
      checkSession();
      // Two requests for the same clip during one scan should share its decoder.
      let pending = scans.get(clipId);
      if (!pending) {
        pending = findZoomPoints(clipId, signal ?? new AbortController().signal, undefined, currentProject)
          .finally(() => scans.delete(clipId));
        scans.set(clipId, pending);
      }
      const analysis = await pending;
      checkSession();
      analysis.assertCurrent();
      const analysisId = crypto.randomUUID();
      results.set(analysisId, { clipId, analysis });
      if (results.size > 4) results.delete(results.keys().next().value!);
      const track = currentProject().timeline.tracks.find(t => t.clips.some(c => c.id === clipId));
      const clip = track?.clips.find(c => c.id === clipId);
      const { points, samples, clipStart } = analysis;
      return { analysisId, points, samples, clipStart, applied: clip ? readAutoZoom(clip) : null };
    },
    async apply(clipId, plan, analysisId) {
      const result = analysisId ? results.get(analysisId) : undefined;
      if (analysisId && result?.clipId !== clipId)
        throw new Error("The zoom suggestions do not match this clip. Run suggest_auto_zooms again.");
      const { commitAutoZoom, stageAutoZoom } = await import("../auto-zoom");
      checkSession();
      if (session) return stageAutoZoom(session, clipId, plan, result?.analysis);
      return commitAutoZoom(clipId, plan, result?.analysis);
    },
  };
}
