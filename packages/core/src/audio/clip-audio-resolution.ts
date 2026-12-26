import { getClipAudioGraph, type ClipAudioLane } from "./clip-audio-keyframes";
import { resolveClipChannelMap, type ChannelPreset, type ClipChannelMap } from "./channel-map";
import type {
  AutomationPoint,
  Clip,
  Timeline,
  Track,
} from "../types/timeline";

import { applyLiveDuckingToLane } from "./live-ducking";

type TimelineWithTracks = Pick<Timeline, "tracks">;

const LINK_TOLERANCE_SECONDS = 0.01;

const getClipAudioTrackIndex = (clip: Clip): number => {
  const sourceTrackIndex = clip.metadata?.sourceAudioTrackIndex;
  return typeof sourceTrackIndex === "number" &&
    Number.isFinite(sourceTrackIndex)
    ? sourceTrackIndex
    : (clip.audioTrackIndex ?? 0);
};

const isAlignedLinkedClip = (clip: Clip, candidate: Clip): boolean =>
  candidate.id !== clip.id &&
  (candidate.mediaId === clip.mediaId ||
    candidate.metadata?.separatedFromClipId === clip.id ||
    clip.metadata?.separatedFromClipId === candidate.id ||
    candidate.metadata?.separatedFromClipId ===
      (clip.metadata?.splitSourceClipId ?? clip.id) ||
    clip.metadata?.separatedFromClipId ===
      (candidate.metadata?.splitSourceClipId ?? candidate.id)) &&
  getClipAudioTrackIndex(candidate) === getClipAudioTrackIndex(clip) &&
  Math.abs(candidate.startTime - clip.startTime) < LINK_TOLERANCE_SECONDS &&
  Math.abs(candidate.inPoint - clip.inPoint) < LINK_TOLERANCE_SECONDS;

export const getLinkedAudioClips = (
  clip: Clip,
  timeline: TimelineWithTracks,
): Array<{ clip: Clip; track: Track }> => {
  const linkedClips: Array<{ clip: Clip; track: Track }> = [];

  for (const track of timeline.tracks) {
    if (track.id === clip.trackId) {
      continue;
    }

    for (const candidate of track.clips) {
      if (isAlignedLinkedClip(clip, candidate)) {
        linkedClips.push({ clip: candidate, track });
      }
    }
  }

  return linkedClips;
};

/** Find the owner without importing native effect processing into editing and startup. */
export const resolveClipEffectSource = (clip: Clip, timeline: TimelineWithTracks): Clip =>
  clip.audioEffects?.length ? clip : getLinkedAudioClips(clip, timeline)
    .find(entry => entry.clip.audioEffects?.length)?.clip ?? clip;

function resolveLane(clip: Clip, timeline: TimelineWithTracks, lane: ClipAudioLane): AutomationPoint[] {
  const local = (item: Clip) => item.automation?.[lane]?.length
    ? item.automation[lane]
    : getClipAudioGraph(item, lane)?.points;
  const points = local(clip);
  if (points) return points;
  for (const linked of getLinkedAudioClips(clip, timeline)) {
    const inherited = local(linked.clip);
    if (inherited) return inherited;
  }
  return [];
}

/** A split keeps its own editable graph keys, so never freeze those as a second, overriding lane. */
export function resolveFragmentAutomation(clip: Clip, timeline: TimelineWithTracks, lane: ClipAudioLane) {
  return getClipAudioGraph(clip, lane) ? [] : resolveLane(clip, timeline, lane);
}

/** The clip's gain curve (or its linked clip's), before live ducking. */
export const resolveClipBaseVolumeAutomation = (clip: Clip, timeline: TimelineWithTracks) =>
  resolveLane(clip, timeline, "volume");

export const resolveClipPanAutomation = (clip: Clip, timeline: TimelineWithTracks) =>
  resolveLane(clip, timeline, "pan");

/** Maintain-audio-pitch flag (default on): the clip's own, else its linked clip's. */
export const resolveClipPitchCorrection = (
  clip: Clip,
  timeline: TimelineWithTracks,
): boolean => {
  if (clip.pitchCorrection !== undefined) return clip.pitchCorrection;
  const linked = getLinkedAudioClips(clip, timeline).find(
    (entry) => entry.clip.pitchCorrection !== undefined,
  );
  return linked?.clip.pitchCorrection ?? true;
};

/**
 * Pan lane and maintain-pitch flag for a clip, with linked-clip fallback. Every preview schedule
 * builder and the export path use this so they cannot drift apart.
 */
export const resolveClipPlaybackAudioParams = (
  clip: Clip,
  timeline: TimelineWithTracks,
  media?: { readonly channelPreset?: ChannelPreset; readonly metadata?: { readonly channels?: number } },
): { panAutomation: AutomationPoint[]; pitchCorrection: boolean; channelMap?: ClipChannelMap } => {
  const channelMap = resolveClipChannelMap(clip, media);
  return {
    panAutomation: resolveClipPanAutomation(clip, timeline),
    pitchCorrection: resolveClipPitchCorrection(clip, timeline),
    ...(channelMap ? { channelMap } : {}),
  };
};

/** The volume lane that is actually heard: the stored lane with live ducking under dialogue applied. */
export const resolveClipVolumeAutomation = (
  clip: Clip,
  timeline: TimelineWithTracks,
): AutomationPoint[] =>
  applyLiveDuckingToLane(
    clip,
    timeline,
    resolveClipBaseVolumeAutomation(clip, timeline),
  );

export const resolveAudibleAudioTarget = (
  clip: Clip,
  timeline: TimelineWithTracks,
): Clip => {
  if (clip.volume > 0) {
    return clip;
  }

  const linkedAudioClip = getLinkedAudioClips(clip, timeline).find(
    (entry) => entry.clip.volume > 0,
  );

  return linkedAudioClip?.clip ?? clip;
};
