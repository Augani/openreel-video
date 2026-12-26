import type { FrameRequest } from "@openreel/agent/visual-tools";
import type { ToolResult } from "@openreel/agent";
import type { Project } from "@openreel/core/types/project";
import { createMediaClip } from "@openreel/core/editing/premiere-edits";
import { interpretedDisplaySize } from "@openreel/core/media/interpretation";
import { calculateProjectDuration } from "@openreel/core/timeline/project-duration";
import { frameIndexAt, frameStartTime } from "@openreel/core/video/frame-time";
import { useTimelineStore } from "../../stores/timeline-store";
import { useEngineStore } from "../../stores/engine-store";
import { createEmptyProject } from "../../stores/project/project-helpers";

function sourceProject(project: Project, mediaId: string): Project {
  const media = project.mediaLibrary.items.find(item => item.id === mediaId);
  if (!media?.blob || (media.type !== "video" && media.type !== "image")) {
    throw new Error("Select an available video or image in the media library");
  }
  const { frameRate, duration } = media.metadata;
  const { width, height } = interpretedDisplaySize(media);
  const base = createEmptyProject("Source", {
    width: width || project.settings.width, height: height || project.settings.height,
    frameRate: frameRate || project.settings.frameRate,
  });
  const clip = createMediaClip(media, "source", "source-clip", { inPoint: 0, outPoint: duration || 5 });
  return {
    ...base, mediaLibrary: { items: [media] },
    timeline: { ...base.timeline, duration: clip.duration, tracks: [{
      id: clip.trackId, name: "Source", type: "video", clips: [clip], transitions: [],
      locked: false, hidden: false, muted: false, solo: false,
    }] },
  };
}

function bypass(project: Project): Project {
  return {
    ...project,
    adjustmentLayers: [],
    timeline: { ...project.timeline, tracks: project.timeline.tracks.map(track => ({
      ...track, clips: track.clips.map(clip => ({
        ...clip, effects: [], colorGrading: undefined,
        keyframes: clip.keyframes.filter(key => !/^(?:fx:|effect\.|colorGrade\.|blur$)/.test(key.property)),
      })),
    })) },
  };
}

export function planFrames(project: Project, request: FrameRequest, playhead: number) {
  const fps = project.settings.frameRate;
  const end = calculateProjectDuration(project);
  if (!Number.isFinite(end) || !Number.isFinite(fps) || !(end > 0) || !(fps > 0)) throw new Error("No frames to inspect. Add footage or specify mediaId.");
  const times = request.frames?.map(frame => frame / fps) ?? request.times ??
    [request.mediaId ? 0 : Math.min(playhead, (Math.ceil(end * fps) - 1) / fps)];
  if (times.some(t => !Number.isFinite(t) || t < 0 || t >= end)) {
    throw new Error(`Choose times from 0 to less than ${end}s (${fps} fps)`);
  }
  const count = times.length * (request.compareEffects ? 2 : 1);
  const columns = request.compareEffects ? 2 : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const edge = Math.min(request.maxSize ?? (count === 1 ? 768 : 416), Math.floor(1920 / Math.max(columns, rows)));
  const { width, height, pixelAspectRatio = 1 } = project.settings;
  const scale = Math.min(1, edge / Math.max(width, width * pixelAspectRatio, height));
  return {
    times, columns, rows, fps, end,
    renderWidth: Math.max(1, Math.round(width * scale)),
    width: Math.max(1, Math.round(width * pixelAspectRatio * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// Sample a small grid. No full-resolution readback is needed for text-only models.
function measure(image: ImageBitmap, scratch: CanvasRenderingContext2D, previous?: Uint8ClampedArray) {
  scratch.drawImage(image, 0, 0, 32, 18);
  const pixels = scratch.getImageData(0, 0, 32, 18).data;
  let total = 0, dark = 0, light = 0, change = 0;
  const count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const y = 0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!;
    total += y;
    if (y < 10) dark++;
    if (y > 245) light++;
    if (previous) for (let c = 0; c < 3; c++) change += Math.abs(previous[i+c]! - pixels[i+c]!);
  }
  return {
    pixels,
    stats: {
      meanLuma: Math.round(total / count), nearBlackPct: Math.round(dark * 100 / count),
      nearWhitePct: Math.round(light * 100 / count),
      ...(previous ? { meanRgbChange: Math.round(change / count / 3 * 10) / 10 } : {}),
    },
  };
}

function canvas(width: number, height: number, read = false) {
  const el = document.createElement("canvas");
  el.width = width;
  el.height = height;
  const ctx = el.getContext("2d", { willReadFrequently: read, alpha: false });
  if (!ctx) throw new Error("Frame inspection needs a 2D canvas");
  return ctx;
}

export async function inspectFrames(input: Project, request: FrameRequest, signal?: AbortSignal): Promise<ToolResult> {
  const project = request.mediaId ? sourceProject(input, request.mediaId) : input;
  const plan = planFrames(project, request, useTimelineStore.getState().playheadPosition);
  const { times, columns, rows, width, height, renderWidth, fps } = plan;
  const engine = useEngineStore.getState().videoEngine;
  if (!engine) throw new Error("The video engine is still loading");
  const reference = request.compareEffects ? bypass(project) : null;
  const footer = times.length > 1 || reference ? 22 : 0;
  const sheet = request.includeImage === false ? null : canvas(columns * width, rows * (height + footer));
  const scratch = canvas(32, 18, true);
  const samples = [];
  let previous: Uint8ClampedArray | undefined;
  const tracks = project.timeline.tracks.filter(t => !t.hidden);
  const trackIds = new Set(tracks.map(t => t.id));
  const lastFrame = Math.ceil(plan.end * fps) - 1;
  for (const time of times) {
    // The sequence holds frame N until (N+1)/fps. Keep source-time requests
    // precise for variable-rate footage and never round past the sequence end.
    const frame = Math.min(frameIndexAt(time, fps), lastFrame);
    const sampleTimeSec = request.mediaId ? time : frameStartTime(frame, fps);
    const active = (item: { startTime: number; duration: number }) =>
      sampleTimeSec >= item.startTime && sampleTimeSec < item.startTime + item.duration;
    const activeClipIds = tracks.flatMap(t => t.clips.filter(active).map(c => c.id));
    const overlayIds = [project.textClips, project.shapeClips, project.svgClips, project.stickerClips, project.motionInstances]
      .flatMap(items => (items ?? []).filter(c => c.trackId && trackIds.has(c.trackId) && active(c)).map(c => c.id));
    for (const view of reference ? [reference, project] : [project]) {
      signal?.throwIfAborted();
      const { image, transitions = [] } = await engine.renderFrame(view, sampleTimeSec, renderWidth, height, {
        includeTransitions: !request.mediaId,
        textClips: view.textClips ?? [], shapeClips: view.shapeClips ?? [],
        svgClips: view.svgClips ?? [], stickerClips: view.stickerClips ?? [], strictMedia: true,
      });
      try {
        signal?.throwIfAborted();
        const mode = request.mediaId ? "source" : view === reference ? "bypass" : "timeline";
        const index = samples.length;
        const x = (index % columns) * width;
        const y = Math.floor(index / columns) * (height + footer);
        if (sheet) {
          sheet.drawImage(image, x, y, width, height);
          if (footer) {
            sheet.fillStyle = "#ffffff";
            sheet.font = "12px monospace";
            sheet.fillText(`${sampleTimeSec.toFixed(3)}s  ${mode}`, x + 4, y + height + 15, Math.max(1, width - 8));
          }
        }
        const { pixels, stats } = measure(image, scratch, view === reference ? undefined : previous);
        previous = pixels;
        // During a dissolve one of the rendered handles is outside its clip's interval.
        const clipIds = new Set(activeClipIds);
        for (const transition of transitions) {
          clipIds.add(transition.clipAId);
          if (transition.clipBId) clipIds.add(transition.clipBId);
        }
        samples.push({
          time, frame, sampleTimeSec, mode, ...stats,
          ...(request.mediaId ? {} : {
            clipIds: [...clipIds], transitions, overlayIds,
            subtitleIds: view.timeline.subtitles
              .filter(c => !c.hidden && sampleTimeSec >= c.startTime && sampleTimeSec < c.endTime).map(c => c.id),
          }),
        });
      } finally {
        image.close();
      }
    }
  }
  return {
    ok: true, summary: `Inspected ${samples.length} ${request.mediaId ? "source" : "timeline"} frame(s)`,
    data: { mediaId: request.mediaId, fps, duration: plan.end, width, height, columns, samples },
    ...(sheet ? { image: { dataUrl: sheet.canvas.toDataURL("image/jpeg", 0.87), mimeType: "image/jpeg" } } : {}),
  };
}
