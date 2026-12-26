import { describe, expect, it, vi } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { getTool } from "./registry";
import { makeEmptyProject } from "./test-fixtures";
import { selectToolsForPrompt } from "./tool-router";
import type { AutoZoomBridge } from "./host";

const point = { time: 1.5, x: 0.73, y: 0.22 };
const clipId = "screen";

function setup() {
  const autoZoom = {
    suggest: vi.fn(async () => ({ analysisId: "abc", clipStart: 4, samples: 51, points: [point], applied: null })),
    apply: vi.fn(async () => ({ points: 1, keyframes: 16 })),
  } satisfies AutoZoomBridge;
  return { host: Object.assign(new HeadlessHost(makeEmptyProject()), { autoZoom }), autoZoom };
}

describe("automatic zoom agent tools", () => {
  it("suggests points without writing and applies only reviewed values", async () => {
    const { host, autoZoom } = setup();
    const found = await executeTool("suggest_auto_zooms", { clipId }, host);
    expect(found.data).toMatchObject({ analysisId: "abc", points: [point] });
    expect(autoZoom.apply).not.toHaveBeenCalled();
    const result = await executeTool("apply_auto_zoom", { clipId, analysisId: "abc", points: [{ ...point, extra: "ignored" }] }, host);
    expect(result.ok).toBe(true);
    expect(autoZoom.apply).toHaveBeenCalledWith(clipId, {
      points: [point], zoom: 1.8, duration: 2.4, easing: "ease-in-out",
    }, "abc");
  });

  it("keeps tool permissions distinct and explicitly removes generated motion", async () => {
    const { host, autoZoom } = setup();
    expect(getTool("suggest_auto_zooms")).toMatchObject({ expensive: true, readOnly: true, destructive: false });
    expect(getTool("apply_auto_zoom")).toMatchObject({ expensive: false, readOnly: false });
    expect(getTool("remove_auto_zoom")).toMatchObject({ readOnly: false, destructive: true });
    await executeTool("remove_auto_zoom", { clipId }, host);
    expect(autoZoom.apply).toHaveBeenCalledWith(clipId, null);
  });

  it("rejects unsafe ranges and malformed input before changing a project", async () => {
    const { host, autoZoom } = setup();
    for (const patch of [{ points: [null] }, { points: [] }, { points: [{ ...point, y: -1 }] },
      { points: Array(65).fill(point) }, { zoom: 5 }, { duration: Infinity }, { easing: "bounce" }, { analysisId: 1 }]) {
      const result = await executeTool("apply_auto_zoom", { clipId, points: [point], ...patch }, host);
      expect(result.error?.code).toBe("INVALID_PARAMS");
    }
    expect(autoZoom.apply).not.toHaveBeenCalled();
  });

  it("routes screen recording requests alongside verification and keeps the tool cap", () => {
    for (const prompt of ["Zoom in on every click in the screen recording", "Apply automatic zooms around the cursor", "Add auto zoom to my tutorial"]) {
      const tools = selectToolsForPrompt(prompt);
      expect(tools, prompt).toEqual(expect.arrayContaining(["suggest_auto_zooms", "apply_auto_zoom", "inspect_frames"]));
      expect(tools.length).toBeLessThanOrEqual(120);
    }
    expect(selectToolsForPrompt("Remove auto zoom on this clip")).toContain("remove_auto_zoom");
  });

  it("explains when a headless host cannot decode the clip", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    for (const tool of ["suggest_auto_zooms", "apply_auto_zoom", "remove_auto_zoom"]) {
      expect((await executeTool(tool, { clipId }, host)).error?.code).toBe("UNSUPPORTED_HOST");
    }
  });
});
