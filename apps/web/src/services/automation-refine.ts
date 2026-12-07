import { v4 as uuidv4 } from "uuid";
import { useProjectStore } from "../stores/project-store";

const BOUNDARY_EPSILON = 0.02;
const MATCH_TOLERANCE = 0.05;

export function batchReplaceSubtitleText(
  findText: string,
  replaceText: string,
): number {
  if (!findText) return 0;
  const store = useProjectStore.getState();
  const matches = store.project.timeline.subtitles.filter((sub) =>
    sub.text.includes(findText),
  );
  if (matches.length === 0) return 0;

  store.beginHistoryGroup("Batch replace subtitles");
  try {
    for (const sub of matches) {
      store.updateSubtitle(sub.id, {
        text: sub.text.split(findText).join(replaceText),
      });
    }
  } finally {
    store.endHistoryGroup();
  }
  return matches.length;
}

export async function deleteSubtitleAndCutSegment(
  subtitleId: string,
): Promise<{ removedSubtitle: boolean; cutClips: number }> {
  const store = useProjectStore.getState();
  const target = store.project.timeline.subtitles.find((s) => s.id === subtitleId);
  if (!target) {
    return { removedSubtitle: false, cutClips: 0 };
  }

  const cutStart = Math.max(0, target.startTime);
  const cutEnd = Math.max(cutStart, target.endTime);
  const cutDuration = cutEnd - cutStart;

  store.beginHistoryGroup("Cut sentence from timeline");
  try {
    await store.executeAction({
      type: "subtitle/remove",
      id: uuidv4(),
      timestamp: Date.now(),
      params: { subtitleId },
    });

    if (cutDuration <= 0.01) {
      return { removedSubtitle: true, cutClips: 0 };
    }

    const candidateTargets = useProjectStore
      .getState()
      .project.timeline.tracks.filter(
        (track) =>
          !track.locked && (track.type === "video" || track.type === "audio"),
      )
      .flatMap((track) =>
        track.clips
          .filter((clip) => {
            const clipEnd = clip.startTime + clip.duration;
            return (
              clipEnd > cutStart + BOUNDARY_EPSILON &&
              clip.startTime < cutEnd - BOUNDARY_EPSILON
            );
          })
          .map((clip) => ({ trackId: track.id, clipId: clip.id })),
      );

    for (const { trackId, clipId } of candidateTargets) {
      const currentClip = useProjectStore
        .getState()
        .project.timeline.tracks.find((t) => t.id === trackId)
        ?.clips.find((c) => c.id === clipId);
      if (!currentClip) continue;

      const currentEnd = currentClip.startTime + currentClip.duration;
      if (cutEnd < currentEnd - BOUNDARY_EPSILON && cutEnd > currentClip.startTime + BOUNDARY_EPSILON) {
        await useProjectStore.getState().splitClip(currentClip.id, cutEnd);
      }

      const trackAfterEndSplit = useProjectStore
        .getState()
        .project.timeline.tracks.find((t) => t.id === trackId);
      const startTarget = trackAfterEndSplit?.clips.find((c) => {
        const end = c.startTime + c.duration;
        return (
          c.startTime < cutStart - BOUNDARY_EPSILON &&
          end > cutStart + BOUNDARY_EPSILON
        );
      });
      if (startTarget) {
        await useProjectStore.getState().splitClip(startTarget.id, cutStart);
      }
    }

    const idsToDelete = useProjectStore
      .getState()
      .project.timeline.tracks.filter(
        (track) =>
          !track.locked && (track.type === "video" || track.type === "audio"),
      )
      .flatMap((track) =>
        track.clips
          .filter((clip) => {
            const clipEnd = clip.startTime + clip.duration;
            return (
              clip.startTime >= cutStart - MATCH_TOLERANCE &&
              clipEnd <= cutEnd + MATCH_TOLERANCE
            );
          })
          .map((clip) => clip.id),
      );

    if (idsToDelete.length > 0) {
      await useProjectStore.getState().rippleDeleteClips(idsToDelete);

      const remainingSubtitles = useProjectStore
        .getState()
        .project.timeline.subtitles.filter(
          (sub) => sub.startTime >= cutEnd - BOUNDARY_EPSILON,
        );
      for (const sub of remainingSubtitles) {
        const nextStart = Math.max(0, sub.startTime - cutDuration);
        const nextEnd = Math.max(nextStart + 0.05, sub.endTime - cutDuration);
        await useProjectStore.getState().executeAction({
          type: "subtitle/replace",
          id: uuidv4(),
          timestamp: Date.now(),
          params: {
            subtitleId: sub.id,
            subtitle: {
              ...sub,
              startTime: nextStart,
              endTime: nextEnd,
            },
          },
        });
      }
    }

    return { removedSubtitle: true, cutClips: idsToDelete.length };
  } finally {
    useProjectStore.getState().endHistoryGroup();
  }
}
