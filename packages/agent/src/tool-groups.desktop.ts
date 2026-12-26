import type { LazyToolGroups } from "./lazy-tool-groups";
import { EXPORT_VIDEO_TOOL, EXPORT_QUEUE_TOOLS } from "./export-queue-tools";
import { PRO_EDIT_TOOLS } from "./pro-edit-tools";
import { INTERCHANGE_TOOLS } from "./interchange-tools";
import { TRACK_AUDIO_RACK_TOOLS } from "./track-audio-rack-tools";
import { AUDIO_ROUTING_TOOLS } from "./audio-routing-tools";
import { LOUDNESS_TOOLS } from "./loudness-tools";
import { COLOR_LIBRARY_TOOLS } from "./color-library-tools";
import { CAPTION_TOOLS } from "./caption-tools";
import { TEXT_STYLE_TOOLS } from "./text-style-tools";
import { BIN_TOOLS } from "./bin-tools";
import { AUDIO_CHANNEL_TOOLS } from "./audio-channel-tools";
import { SEQUENCE_TOOLS } from "./sequence-tools";
import { GRAPHIC_TOOLS } from "./graphic-tools";
import { MULTICAM_SOURCE_TOOLS } from "./multicam-source-tools";
import { RENDER_CACHE_TOOLS } from "./render-cache-tools";
import { STILL_EXPORT_TOOLS } from "./still-export-tools";
import { PATH_TOOLS } from "./path-tools";
import { APP_STATE_TOOLS } from "./app-state-tools";
import { PROXY_TOOLS } from "./proxy-tools";
import { MOTION_TRACKING_TOOLS } from "./motion-tracking-tools";
import { AUTO_ZOOM_TOOLS } from "./auto-zoom-tools";
import { AUDIO_REPAIR_TOOLS } from "./audio-repair-tools";
import { EFFECT_INSTANCE_TOOLS } from "./effect-instance-tools";
import { TRANSITION_TOOLS } from "./transition-tools";
import { KEYFRAME_GRAPH_TOOLS } from "./keyframe-graph-tools";
import { TIME_INTERPOLATION_TOOLS } from "./time-interpolation-tools";
import { VR_TOOLS } from "./vr-tools";
import { AUDIO_SPECTRAL_TOOLS } from "./audio-spectral-tools";
import { AUDIO_DEREVERB_TOOLS } from "./audio-dereverb-tools";

// Native bundles merge small chunks, so a group can share code with the registry.
// Use static imports and postpone reading the groups until the registry's first request.
export function loadLazyToolGroups(): () => LazyToolGroups {
  return readToolGroups;
}

function readToolGroups(): LazyToolGroups {
  return {
    exportVideo: EXPORT_VIDEO_TOOL,
    groups: [
      ...PRO_EDIT_TOOLS,
      ...INTERCHANGE_TOOLS,
      ...TRACK_AUDIO_RACK_TOOLS,
      ...AUDIO_ROUTING_TOOLS,
      ...LOUDNESS_TOOLS,
      ...COLOR_LIBRARY_TOOLS,
      ...CAPTION_TOOLS,
      ...TEXT_STYLE_TOOLS,
      ...BIN_TOOLS,
      ...AUDIO_CHANNEL_TOOLS,
      ...SEQUENCE_TOOLS,
      ...GRAPHIC_TOOLS,
      ...MULTICAM_SOURCE_TOOLS,
      ...RENDER_CACHE_TOOLS,
      ...EXPORT_QUEUE_TOOLS,
      ...STILL_EXPORT_TOOLS,
      ...PATH_TOOLS,
      ...APP_STATE_TOOLS,
      ...PROXY_TOOLS,
      ...MOTION_TRACKING_TOOLS,
      ...AUTO_ZOOM_TOOLS,
      ...AUDIO_REPAIR_TOOLS,
      ...EFFECT_INSTANCE_TOOLS,
      ...TRANSITION_TOOLS,
      ...KEYFRAME_GRAPH_TOOLS,
      ...TIME_INTERPOLATION_TOOLS,
      ...VR_TOOLS,
      ...AUDIO_SPECTRAL_TOOLS,
      ...AUDIO_DEREVERB_TOOLS,
    ],
  };
}
