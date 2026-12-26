import type { EditSchema } from "@openreel/core/editing/safe-json";
import { DEFAULT_AUTO_ZOOM, MAX_ZOOM_POINTS } from "@openreel/core/video/auto-zoom";

const clipId = { type: "string" as const, minLength: 1 };
const coordinate = { type: "number" as const, minimum: 0, maximum: 1 };
const object = <P extends Record<string, EditSchema>>(properties: P, required: string[] = ["clipId"]) => ({
  type: "object" as const, properties, required, additionalProperties: false,
});

/** Keep the same input shape in the draft editor and desktop MCP. */
export const autoZoomSchemas = {
  suggest_auto_zooms: object({ clipId }),
  apply_auto_zoom: object({
    clipId,
    points: {
      type: "array", minItems: 1, maxItems: MAX_ZOOM_POINTS,
      items: object({ time: { type: "number", minimum: 0 }, x: coordinate, y: coordinate }, ["time", "x", "y"]),
    },
    analysisId: { type: "string", minLength: 1 },
    zoom: { type: "number", minimum: 1.1, maximum: 4, default: DEFAULT_AUTO_ZOOM.zoom },
    duration: { type: "number", minimum: 0.6, maximum: 10, default: DEFAULT_AUTO_ZOOM.duration, description: "Seconds per isolated zoom including both ramps. Nearby points share one continuous shot." },
    easing: { type: "string", enum: ["ease-in-out", "linear"] },
  }, ["clipId", "points"]),
  remove_auto_zoom: object({ clipId }),
};
