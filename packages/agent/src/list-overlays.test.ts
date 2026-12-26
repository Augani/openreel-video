import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { getTool } from "./registry";
import { makeEmptyProject, makeProjectWithClip } from "./test-fixtures";
import { listOverlays } from "./list-overlays";
import { selectToolsForPrompt } from "./tool-router";
import type { Project } from "@openreel/core/types/project";

describe("list_overlays", () => {
  function projectWithOverlays(): Project {
    const empty = makeProjectWithClip();
    return {
      ...empty,
      timeline: {
        ...empty.timeline,
        tracks: [{ ...empty.timeline.tracks[0], id: "tt", type: "text", clips: [] }],
        subtitles: [{ id: "s1", text: "Hello there", startTime: 1, endTime: 2.5 }],
      },
      textClips: [
        { id: "t1", trackId: "tt", startTime: 0.5, duration: 3, text: "Title", style: {}, transform: {}, keyframes: [] },
      ],
    } as unknown as Project;
  }

  it("is a read-only tool", () => {
    expect(getTool("list_overlays")?.readOnly).toBe(true);
  });

  it("lists text clips and subtitles with their timings in seconds", async () => {
    const res = await executeTool("list_overlays", {}, new HeadlessHost(projectWithOverlays()));
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({
      textClips: [{ id: "t1", trackId: "tt", text: "Title", startSec: 0.5, endSec: 3.5, durationSec: 3 }],
      subtitles: [{ id: "s1", text: "Hello there", startSec: 1, endSec: 2.5, durationSec: 1.5 }],
    });
  });

  it("returns empty lists for a project with no overlays", async () => {
    const res = await executeTool("list_overlays", {}, new HeadlessHost(makeEmptyProject()));
    expect(res.data).toEqual({
      textClips: [], shapeClips: [], svgClips: [], stickerClips: [], motionInstances: [], subtitles: [],
    });
  });

  it("sees engine-owned titles between saves and reports matching counts", async () => {
    const host = Object.assign(new HeadlessHost(makeEmptyProject()), { getFullProject: projectWithOverlays });
    const read = await executeTool("list_overlays", {}, host);
    expect(read.data).toMatchObject({ textClips: [{ id: "t1" }], subtitles: [{ id: "s1" }] });
    expect((await executeTool("get_editor_state", {}, host)).data).toMatchObject({ overlayCount: 1, subtitleCount: 1 });
    expect(host.getProject().textClips).toBeUndefined();
    expect(selectToolsForPrompt("Which title is visible here?")).toContain("list_overlays");
  });

  it("uses the same inclusive start and exclusive end as frame inspection", () => {
    const project = projectWithOverlays();
    expect(listOverlays(project, { timeSec: 0.5 }).textClips).toHaveLength(1);
    expect(listOverlays(project, { timeSec: 3.5 }).textClips).toHaveLength(0);
    expect(listOverlays(project, { timeSec: 2.5 }).subtitles).toHaveLength(0);
    expect(listOverlays(project, { fromSec: 0.5, toSec: 1 }).subtitles).toHaveLength(0);
    expect(listOverlays(project, { fromSec: 1, toSec: 2 }).textClips).toHaveLength(1);
    expect(listOverlays(project, { fromSec: 2.5 }).subtitles).toHaveLength(0);
  });

  it("lists graphics and Motion by editable ID without embedding assets or style data", () => {
    const project = projectWithOverlays();
    const timing = { trackId: "tt", startTime: 1, duration: 1 };
    const scene = {
      ...project,
      shapeClips: [{ ...timing, id: "box", shapeType: "rectangle", pathData: "PRIVATE" }],
      svgClips: [{ ...timing, id: "svg", svgContent: "PRIVATE" }],
      stickerClips: [{ ...timing, id: "emoji", name: "Fire", type: "emoji", imageUrl: "PRIVATE" }],
      motionInstances: [{ ...timing, id: "comp", compositionId: "title", variableOverrides: { label: "PRIVATE" } }],
    } as unknown as Project;
    const page = listOverlays(scene, { trackId: "tt", visibleOnly: true });
    expect(page).toMatchObject({
      shapeClips: [{ id: "box", shapeType: "rectangle" }], svgClips: [{ id: "svg" }],
      stickerClips: [{ id: "emoji", type: "emoji", name: "Fire" }],
      motionInstances: [{ id: "comp", compositionId: "title" }], subtitles: [],
    });
    expect(JSON.stringify(page)).not.toContain("PRIVATE");
    expect(listOverlays(scene, { kind: "motion" })).toMatchObject({ textClips: [], motionInstances: [{ id: "comp" }] });
  });

  it("keeps hidden tracks and caption languages inspectable without claiming they appear in the picture", () => {
    const project = projectWithOverlays();
    const cue = project.timeline.subtitles[0];
    const hidden = {
      ...project, timeline: { ...project.timeline,
        tracks: project.timeline.tracks.map(t => ({ ...t, hidden: true })),
        subtitles: [{ ...cue, hidden: true, language: "vi", captionTrackId: "vi-track", speaker: "Ngọc" }],
      },
    };
    expect(listOverlays(hidden, { timeSec: 1 })).toMatchObject({
      textClips: [{ hidden: true }], subtitles: [{ hidden: true, language: "vi", trackId: "vi-track", speaker: "Ngọc" }],
    });
    expect(listOverlays(hidden, { visibleOnly: true })).toMatchObject({ textClips: [], subtitles: [] });
    expect(listOverlays(hidden, { trackId: "vi-track" })).toMatchObject({ textClips: [], subtitles: [{ id: "s1" }] });
  });

  it("pages across kinds after filtering and stops after finding the next match", () => {
    const project = projectWithOverlays();
    const cue = project.timeline.subtitles[0];
    const subtitles = Array.from({ length: 6000 }, (_, i) => ({ ...cue, id: String(i) }));
    const large = { ...project, timeline: { ...project.timeline, subtitles } };
    Object.defineProperty(subtitles[80], "text", { get() { throw new Error("read beyond page"); } });
    const first = listOverlays(large);
    expect(first.textClips).toHaveLength(1);
    expect(first.subtitles).toHaveLength(49);
    expect(first.nextOffset).toBe(50);
    expect(listOverlays(large, { offset: first.nextOffset, limit: 1 }).subtitles[0].id).toBe("49");
    const last = listOverlays(large, { kind: "subtitle", offset: 5999, limit: 1 });
    expect(last.subtitles[0].id).toBe("5999");
    expect(last.nextOffset).toBeUndefined();
  });

  it("bounds long titles without splitting emoji and reads the complete title by ID", () => {
    const project = projectWithOverlays();
    const text = "A".repeat(1023) + "🎥";
    const scene = { ...project, textClips: [{ ...project.textClips![0], text }] };
    const preview = listOverlays(scene).textClips[0];
    expect(preview).toMatchObject({ textTruncated: true, text: "A".repeat(1023) });
    expect(listOverlays(scene, { overlayId: preview.id })).toMatchObject({ textClips: [{ text }], subtitles: [] });
  });

  it.each([
    { offset: -1 }, { limit: 0 }, { limit: 101 }, { offset: 1.5 }, { limit: 1.5 }, { timeSec: -1 },
    { timeSec: 1, fromSec: 0 }, { toSec: 1, fromSec: 1 }, { kind: "footage" }, { unknown: 1 },
  ])("rejects invalid filters %j", async args => {
    const result = await executeTool("list_overlays", args, new HeadlessHost(projectWithOverlays()));
    expect(result.ok).toBe(false);
  });
});
