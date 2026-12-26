import { DEFAULT_AUTO_ZOOM, validateZoomPlan, type AutoZoomPlan } from "@openreel/core/video/auto-zoom";
import type { RegisteredTool } from "./registry";
import { autoZoomSchemas } from "./auto-zoom-schema";
import type { ToolResult } from "./types";

const invalid = (message: string, code = "INVALID_PARAMS"): ToolResult => ({ ok: false, summary: message, error: { code, message } });
const unsupported = () => invalid("Auto Zoom requires an open project in the web or desktop editor.", "UNSUPPORTED_HOST");

export const AUTO_ZOOM_TOOLS: RegisteredTool[] = [
  {
    name: "suggest_auto_zooms",
    domain: "transform", title: "Suggest automatic zooms",
    description: "Scan a screen recording locally for a button highlight or a cursor coming to rest. Returns estimated focus points, the current zooms and an analysisId without editing. Times are seconds from clip start. Add clipStart to time for a timeline position. Check suggestions with inspect_frames before apply_auto_zoom. The scan uses video pixels only.",
    inputSchema: autoZoomSchemas.suggest_auto_zooms,
    readOnly: true, expensive: true, destructive: false,
    async handler(args, host) {
      host.requireOpenProject();
      if (!host.autoZoom) return unsupported();
      if (typeof args.clipId !== "string" || !args.clipId.trim()) return invalid("clipId is required.");
      const data = await host.autoZoom.suggest(args.clipId);
      return { ok: true, summary: `Found ${data.points.length} possible zoom points in ${data.samples} samples.`, data };
    },
  },
  {
    name: "apply_auto_zoom",
    domain: "transform", title: "Apply Auto Zoom",
    description: "Zoom in on screen recording details, pan between nearby focus points, and ease back to the original framing. Use suggested or manual points with clip-local time in seconds and normalized source x,y (0,0 top left). Include analysisId for suggestions. Replaces prior Auto Zoom moves on this clip in one undo step. Existing manual position or scale keys are protected. Verify with inspect_frames.",
    inputSchema: autoZoomSchemas.apply_auto_zoom,
    readOnly: false, expensive: false, destructive: false,
    async handler(args, host) {
      host.requireOpenProject();
      if (!host.autoZoom) return unsupported();
      if (typeof args.clipId !== "string" || !args.clipId.trim()) return invalid("clipId is required.");
      if (args.analysisId !== undefined && (typeof args.analysisId !== "string" || !args.analysisId.trim())) return invalid("Invalid analysisId.");
      const plan = {
        points: args.points,
        zoom: args.zoom === undefined ? DEFAULT_AUTO_ZOOM.zoom : args.zoom,
        duration: args.duration === undefined ? DEFAULT_AUTO_ZOOM.duration : args.duration,
        easing: args.easing === undefined ? DEFAULT_AUTO_ZOOM.easing : args.easing,
      } as AutoZoomPlan;
      try {
        // The host checks the current clip length and frame rate before writing.
        validateZoomPlan(plan, Infinity);
      } catch (error) {
        return invalid(error instanceof Error ? error.message : "Invalid zoom settings.");
      }
      plan.points = plan.points.map(({ time, x, y }) => ({ time, x, y }));
      const data = await host.autoZoom.apply(args.clipId, plan, args.analysisId as string | undefined);
      return { ok: true, summary: `Applied ${data.points} focus points as ${data.keyframes} editable keyframes.`, data };
    },
  },
  {
    name: "remove_auto_zoom",
    domain: "transform", title: "Remove Auto Zoom",
    description: "Remove the generated Auto Zoom keyframes and saved focus points from a clip. Keeps other animation. Undoable.",
    inputSchema: autoZoomSchemas.remove_auto_zoom,
    readOnly: false, expensive: false, destructive: true,
    async handler(args, host) {
      host.requireOpenProject();
      if (!host.autoZoom) return unsupported();
      if (typeof args.clipId !== "string" || !args.clipId.trim()) return invalid("clipId is required.");
      const data = await host.autoZoom.apply(args.clipId, null);
      return { ok: true, summary: "Auto Zoom is off for this clip.", data };
    },
  },
];
