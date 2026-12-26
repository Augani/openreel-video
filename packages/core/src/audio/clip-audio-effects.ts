import type { Clip, Effect, Timeline } from "../types/timeline";
import { resolveClipEffectSource } from "./clip-audio-resolution";
import { bakeNativePluginAutomation } from "./native-plugin/native-plugin-effect";

type TimelineWithTracks = Pick<Timeline, "tracks">;

/**
 * The audio effect chain a clip plays (its own, else its linked clip's) with hosted-plugin automation baked in. Lives apart
 * from clip-audio-resolution so the edit path, which only needs the volume lanes, does not pull the plugin code into the
 * startup chunk.
 */
export const resolveClipAudioEffects = (
  clip: Clip,
  timeline: TimelineWithTracks,
): Effect[] => {
  const source = resolveClipEffectSource(clip, timeline);
  return source.audioEffects?.length ? bakeNativePluginAutomation(source.audioEffects, source) : [];
};
