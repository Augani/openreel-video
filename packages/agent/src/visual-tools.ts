import { listOverlays, OVERLAY_KINDS, type OverlayFilter } from "./list-overlays";
import { reviewTimeline } from "./timeline-review";
import { editSnapshot } from "@openreel/core/actions/handlers/edit-snapshot";
import { createMediaClip } from "@openreel/core/editing/premiere-edits";
import { PORTABLE_VIDEO_EFFECTS, VIDEO_EDIT_PARAM_SCHEMAS } from "@openreel/core/editing/portable-project";
import {
  editArray as arr, editBoolean as bool, editEnum as en, editId as id,
  editNumber as num, editObject as obj, editTime as time, validateEditJSON,
} from "@openreel/core/editing/safe-json";
import { interpretedDisplaySize } from "@openreel/core/media/interpretation";
import { calculateProjectDuration } from "@openreel/core/timeline/project-duration";
import type { Project } from "@openreel/core/types/project";
import { EASING_TYPES, type EasingType, type Track, type Keyframe } from "@openreel/core/types/timeline";
import { getDefaultEffectParams } from "@openreel/core/video/effect-defaults";
import { getAnimatableEffectParams, upsertEffectParamKeyframe } from "@openreel/core/video/effect-instance-keyframes";
import { toRuntimeVideoEffectParams } from "@openreel/core/video/effect-parameter-units";
import { createEffectPreset } from "@openreel/core/video/effect-presets";
import type { EditingHost } from "./host";
import type { RegisteredTool } from "./registry";
import type { ToolResult } from "./types";

export interface FrameRequest {
  times?: number[];
  frames?: number[];
  mediaId?: string;
  maxSize?: number;
  includeImage?: boolean;
  compareEffects?: boolean;
}

const params = obj(Object.fromEntries(Object.values(VIDEO_EDIT_PARAM_SCHEMAS)
  .flatMap(schema => Object.entries(schema.properties ?? {}).map(([name, value]) =>
    [name, value.type === "number" ? num() : value]))));
const keyframe = obj({ param: id, at: num(0, 1), value: num(), easing: en(EASING_TYPES) }, ["param", "at", "value"]);
const effectStep = obj({ type: en(PORTABLE_VIDEO_EFFECTS), params, animation: arr(keyframe, 32) }, ["type"]);
const positions = ["top-left", "top-right", "bottom-left", "bottom-right", "center"] as const;

export const visualSchemas = {
  review_timeline: obj({ shortFrames: num(1, 120), offset: num(0, 10000000) }),
  list_overlays: obj({
    kind: en(OVERLAY_KINDS), trackId: id, overlayId: id, visibleOnly: bool,
    timeSec: time, fromSec: time, toSec: time, offset: num(0, 10_000_000), limit: num(1, 100),
  }),
  inspect_frames: obj({
    times: arr(time, 9), frames: arr(num(0, 100_000_000), 9), mediaId: id,
    maxSize: num(96, 1280), includeImage: bool, compareEffects: bool,
  }),
  describe_video_effects: obj({ types: arr(en(PORTABLE_VIDEO_EFFECTS), 12) }),
  create_custom_effect: obj({
    name: { type: "string", maxLength: 100 }, clipId: id, steps: arr(effectStep, 12),
  }, ["name", "clipId", "steps"]),
  add_media_overlay: obj({
    mediaId: id, startTime: time, duration: num(0.001, 86400), sourceIn: time,
    position: en(positions), scale: num(0.01, 1), margin: num(0, 0.45), opacity: num(0, 1),
    volume: num(0, 4), borderRadius: num(0, 1000),
  }, ["mediaId", "startTime", "duration"]),
};

interface Step {
  type: string;
  params?: Record<string, unknown>;
  animation?: { param: string; at: number; value: number; easing?: EasingType }[];
}

const uuid = () => crypto.randomUUID();
const fullProject = (host: EditingHost) => host.getFullProject?.() ?? host.getProject();

// Build the entire edit before dispatch. Both the live host and the isolated
// chat draft must see one undoable change, even if validation fails late.
async function commit(host: EditingHost, project: Project, summary: string, data: unknown): Promise<ToolResult> {
  const result = await host.applyAction({
    type: "project/applyEditSnapshot", id: uuid(), timestamp: Date.now(),
    params: { snapshot: editSnapshot(project) },
  });
  if (!result.success) throw new Error(result.error?.message ?? "Edit failed");
  return { ok: true, summary, data };
}

function createLook(args: Record<string, unknown>, host: EditingHost) {
  const project = fullProject(host);
  const track = project.timeline.tracks.find(t => t.clips.some(c => c.id === args.clipId));
  const clip = track?.clips.find(c => c.id === args.clipId);
  if (!track || !clip || !(clip.duration > 0)) throw new Error("Choose an existing visual clip");
  if (track.locked) throw new Error("The target track is locked");
  const media = project.mediaLibrary.items.find(item => item.id === clip.mediaId);
  if (media?.type === "audio" || clip.metadata?.sourceMonitorComponent === "audio") throw new Error("Select a video or image clip");
  const steps = args.steps as Step[];
  if (!steps.length) throw new Error("Provide at least one effect step");
  let keys: Keyframe[] = [];
  const effects = steps.map(({ type, params = {}, animation = [] }) => {
    const schema = VIDEO_EDIT_PARAM_SCHEMAS[type]!;
    validateEditJSON(params, schema, type);
    const effect = {
      id: uuid(), type, enabled: true,
      params: { ...getDefaultEffectParams(type), ...toRuntimeVideoEffectParams(type, params) },
    };
    const numeric = new Set(getAnimatableEffectParams(effect).map(p => p.key));
    for (const { param, at, value, easing } of animation) {
      const range = schema.properties?.[param];
      if (!numeric.has(param) || range?.type !== "number") throw new Error(`Cannot animate ${type}.${param}`);
      validateEditJSON(value, range, `${type}.${param}`);
      const runtime = toRuntimeVideoEffectParams(type, { [param]: value });
      keys = upsertEffectParamKeyframe(keys, effect.id, param, {
        time: at * clip.duration, value: runtime[param] as number, easing: easing ?? "linear",
      }, uuid);
    }
    return effect;
  });
  const preset = createEffectPreset({ effects, keyframes: keys, duration: clip.duration }, {
    id: uuid(), timing: "relative", name: String(args.name),
  });
  if (!preset.ok) throw new Error(preset.error);
  const updated = { ...clip, effects: [...clip.effects, ...effects], keyframes: [...clip.keyframes, ...keys] };
  const tracks = project.timeline.tracks.map(t => t === track
    ? { ...track, clips: t.clips.map(c => c === clip ? updated : c) } : t);
  return commit(host, {
    ...project, timeline: { ...project.timeline, tracks }, effectPresets: [...project.effectPresets ?? [], preset.value],
  }, `Created and applied ${preset.value.name}`, {
    clipId: clip.id, presetId: preset.value.id, effectIds: effects.map(e => e.id), keyframes: keys.length,
  });
}

function addOverlay(args: Record<string, unknown>, host: EditingHost) {
  const project = fullProject(host);
  const media = project.mediaLibrary.items.find(m => m.id === args.mediaId);
  if (!media || !["image", "video"].includes(media.type)) throw new Error("Select a library image or video");
  const startTime = Number(args.startTime), duration = Number(args.duration), sourceIn = Number(args.sourceIn ?? 0);
  if (startTime + duration > 86400 || (media.type === "image" ? sourceIn !== 0 :
      !(sourceIn + duration <= media.metadata.duration + 1e-7))) throw new Error("Overlay range exceeds the available duration");
  const trackId = uuid(), clipId = uuid();
  const base = createMediaClip(media, trackId, clipId, { inPoint: sourceIn, outPoint: sourceIn + duration });
  const position = String(args.position ?? "bottom-right"), scale = Number(args.scale ?? 0.3);
  const margin = Number(args.margin ?? 0.04);
  const { width, height, pixelAspectRatio = 1 } = project.settings;
  const size = interpretedDisplaySize(media);
  const canvasAspect = width * pixelAspectRatio / height;
  const aspect = size.width && size.height ? size.width / size.height : canvasAspect;
  // Contain uses the limiting axis. Measure margins from the visible edge
  // even when the overlay and the sequence have different aspect ratios.
  const inset = (fraction: number) => position === "center" ? 0 : Math.max(0, (1 - scale * fraction) / 2 - margin);
  const x = inset(Math.min(1, aspect / canvasAspect)) * width * (position.endsWith("left") ? -1 : 1);
  const y = inset(Math.min(1, canvasAspect / aspect)) * height * (position.startsWith("top") ? -1 : 1);
  const clip = {
    ...base, startTime, duration, outPoint: sourceIn + duration, volume: Number(args.volume ?? 0),
    transform: { ...base.transform, position: { x, y }, scale: { x: scale, y: scale },
      opacity: Number(args.opacity ?? 1), borderRadius: Number(args.borderRadius ?? 0) },
  };
  const track: Track = {
    id: trackId, name: "Overlay", type: "video", clips: [clip], transitions: [],
    hidden: false, locked: false, muted: false, solo: false,
  };
  const next = { ...project, timeline: { ...project.timeline, tracks: [track, ...project.timeline.tracks] } };
  next.timeline.duration = calculateProjectDuration(next);
  return commit(host, next, "Added media overlay", { clipId, trackId, startTime, duration, transform: clip.transform });
}

function tool(name: keyof typeof visualSchemas, domain: RegisteredTool["domain"], title: string,
  description: string, run: RegisteredTool["handler"]): RegisteredTool {
  return {
    name, domain, title, description, readOnly: domain === "read", destructive: false, expensive: false,
    inputSchema: { ...visualSchemas[name] },
    handler: async (args, host) => {
      validateEditJSON(args, visualSchemas[name]);
      return run(args, host);
    },
  };
}

export const visualTools = [
  tool("review_timeline", "read", "Review timeline",
    "Check the active sequence for potential gaps across visible picture tracks, clips of at most shortFrames frames (default 3), missing source references and overlapping captions. Returns up to 50 findings with IDs and inspectAt seconds for inspect_frames. Use offset to page. These are structural hints, not proof of an error.",
    (args, host) => {
      const threshold = Number(args.shortFrames ?? 3), offset = Number(args.offset ?? 0);
      if (!Number.isInteger(threshold) || !Number.isInteger(offset)) throw new Error("Use whole frames and a whole offset");
      const data = reviewTimeline(fullProject(host), threshold, offset);
      return { ok: true, summary: `Found ${data.total} timeline item(s) to review`, data };
    }),
  tool("list_overlays", "read", "List overlays",
    "Read text, shape, SVG, sticker, Motion and subtitle IDs and timings in the active sequence. Use timeSec for one frame or fromSec/toSec for a range (end excluded). visibleOnly skips hidden layers. Optional kind, trackId or overlayId. Returns up to 50 entries by default (limit 1–100). Pass nextOffset as offset for the next page. Use overlayId to read the full text when textTruncated is true. Media overlays are in list_clips.",
    (args, host) => {
      const data = listOverlays(fullProject(host), args as OverlayFilter);
      return { ok: true, summary: "Listed overlays", data };
    }),
  tool("inspect_frames", "read", "Inspect frames",
    "See the composited timeline including pending edits or pass mediaId for original footage. Supply times in seconds OR zero-based integer frames (1-9), default playhead or source start. Returns an ordered contact sheet, luma, requested time and sampleTimeSec. Timeline frames use the sequence grid. clipIds includes both sides of a rendered transition. transitions gives IDs, type, trackId and progress before easing. Use sampleTimeSec for list_overlays. compareEffects shows pairs with clip effects and grading bypassed then enabled (up to 4 times). maxSize is the longest tile edge, 96-1280. Set includeImage=false for text-only models. No seek or file export.",
    (args, host) => {
      if (!host.inspectFrames) throw new Error("Frame inspection requires the live web or desktop editor");
      const { times, frames, compareEffects, mediaId } = args as FrameRequest;
      if (times && frames) throw new Error("Supply times or frames, not both");
      const count = (times ?? frames)?.length ?? 1;
      if (!count || (compareEffects && (count > 4 || mediaId))) throw new Error("Compare 1–4 timeline samples or inspect 1–9 frames");
      if (frames?.some(frame => !Number.isInteger(frame))) throw new Error("Frame indices must be integers");
      return host.inspectFrames(args);
    }),
  tool("describe_video_effects", "read", "Describe video effects",
    "List effect types for create_custom_effect, or pass up to 12 types to get exact parameter keys, ranges and animatable properties. Values for recipes are normalized.",
    (args) => {
      const types = args.types as string[] | undefined;
      return { ok: true, summary: "Custom effect ingredients", data: types?.length ? types.map(type => ({
        type, params: VIDEO_EDIT_PARAM_SCHEMAS[type]!.properties,
        animate: getAnimatableEffectParams({ type, params: getDefaultEffectParams(type) ?? {} })
          .map(p => p.key).filter(key => VIDEO_EDIT_PARAM_SCHEMAS[type]!.properties?.[key]?.type === "number"),
      })) : PORTABLE_VIDEO_EFFECTS };
    }),
  tool("create_custom_effect", "effect", "Create custom effect",
    "Compose 1–12 editable effects in order, append to clipId and save a reusable named relative preset. Each step has type, params and optional animation points {param, at, value, easing}. at is a fraction of clip duration (0–1). Use describe_video_effects for normalized ranges. Returns presetId and effectIds. Verify with inspect_frames.",
    createLook),
  tool("add_media_overlay", "graphics", "Add media overlay",
    "Place a library image or video as picture-in-picture on a new top track. startTime, duration, optional sourceIn in seconds. Defaults to bottom-right, scale 0.3 of contained size, margin 0.04 of frame, opacity 1 and muted audio (volume 0). Returns clipId for further transforms, animation and effects.",
    addOverlay),
];
