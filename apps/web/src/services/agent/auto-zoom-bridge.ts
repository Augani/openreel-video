import type { AutoZoomBridge } from "@openreel/agent";
import type { ZoomAnalysis } from "../auto-zoom";
import { useProjectStore } from "../../stores/project-store";

export function createAutoZoomBridge(): AutoZoomBridge {
  const results = new Map<string, { clipId: string; analysis: ZoomAnalysis }>();
  const scans = new Map<string, Promise<ZoomAnalysis>>();
  return {
    async suggest(clipId) {
      const { findZoomPoints, readAutoZoom } = await import("../auto-zoom");
      // Two requests for the same clip during one scan should share its decoder.
      let pending = scans.get(clipId);
      if (!pending) {
        pending = findZoomPoints(clipId, new AbortController().signal)
          .finally(() => scans.delete(clipId));
        scans.set(clipId, pending);
      }
      const analysis = await pending;
      analysis.assertCurrent();
      const analysisId = crypto.randomUUID();
      results.set(analysisId, { clipId, analysis });
      if (results.size > 4) results.delete(results.keys().next().value!);
      const clip = useProjectStore.getState().getClip(clipId);
      const { points, samples, clipStart } = analysis;
      return { analysisId, points, samples, clipStart, applied: clip ? readAutoZoom(clip) : null };
    },
    async apply(clipId, plan, analysisId) {
      const result = analysisId ? results.get(analysisId) : undefined;
      if (analysisId && result?.clipId !== clipId)
        throw new Error("The zoom suggestions do not match this clip. Run suggest_auto_zooms again.");
      const { commitAutoZoom } = await import("../auto-zoom");
      return commitAutoZoom(clipId, plan, result?.analysis);
    },
  };
}
