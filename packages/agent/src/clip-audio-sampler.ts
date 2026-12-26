import type { Project } from "@openreel/core/types/project";
import type { Clip } from "@openreel/core/types/timeline";
import { getPanFromAudioEffects } from "@openreel/core/audio/audio-effect-routing";
import {
  resolveClipEffectSource,
  resolveClipPanAutomation,
  resolveClipVolumeAutomation,
} from "@openreel/core/audio/clip-audio-resolution";
import { sampleClipAutomation } from "@openreel/core/audio/clip-automation-sample";
import { sanitizePanAutomationPoints } from "@openreel/core/audio/clip-pan-automation";
import { sanitizeVolumeAutomationPoints } from "@openreel/core/audio/clip-volume-automation";
import { isSurroundLayout } from "@openreel/core/audio/surround";

/** Resolve linked lanes and live ducking once per request, then sample the clip controls. */
export function makeClipAudioSampler(clip: Clip, project: Project) {
  const { timeline } = project;
  const volume = sanitizeVolumeAutomationPoints(resolveClipVolumeAutomation(clip, timeline));
  const pan = isSurroundLayout(project.settings)
    ? null
    : sanitizePanAutomationPoints(resolveClipPanAutomation(clip, timeline));
  const effects = resolveClipEffectSource(clip, timeline).audioEffects;
  const basePan = getPanFromAudioEffects(
    (effects?.length ? effects : clip.effects).filter((effect) => effect.enabled),
  );
  return (time: number) => ({
    volume: sampleClipAutomation(volume, time, clip.volume).value,
    pan: pan ? sampleClipAutomation(pan, time, basePan).value : null,
  });
}
