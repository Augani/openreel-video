import { beforeEach, describe, expect, it, vi } from "vitest";
import { runTurn, type AgentEvent, type LLMClient, type ToolResult } from "@openreel/agent";
import { createPortableEdit, VIDEO_EDIT_PARAM_SCHEMAS } from "@openreel/core/editing/portable-project";
import type { Project } from "@openreel/core";
import type { EditSchema } from "@openreel/core/editing/safe-json";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { EditingSession } from "./editing-session";
import { editingToolDefs, editingToolReadOnly, executeEditingTool, EDITING_SYSTEM } from "./editing-tools";
import { renderCacheService } from "../render-cache-service";

function data(result: ToolResult): Record<string, unknown> {
  expect(result.ok, result.error?.message).toBe(true);
  return result.data as Record<string, unknown>;
}

function mediaTrack(project: Pick<Project, "timeline">) {
  return project.timeline.tracks.find((track) => track.clips.some((clip) => clip.mediaId === "source-video"))!;
}

async function addFixtureClip(session: EditingSession) {
  const { trackId } = data(await executeEditingTool("add_track", { trackType: "video" }, session));
  const { clipId } = data(await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 0 }, session));
  return { trackId, clipId };
}

describe("browser AI media and effect tools", () => {
  beforeEach(() => {
    useProjectStore.getState().createNewProject("Media edits");
    const { project } = useProjectStore.getState();
    useProjectStore.setState({ project: { ...project, mediaLibrary: { items: [{
      id: "source-video", name: "source.mp4", type: "video", blob: new Blob(["fixture"]),
      fileHandle: null, thumbnailUrl: null, waveformData: null,
      metadata: { duration: 10, width: 640, height: 360, frameRate: 24, codec: "avc", sampleRate: 48000, channels: 2, fileSize: 7 },
    }] } } });
  });

  it("can keep editing a newly placed zoomed clip and transfer its motion to a portable project", async () => {
    const session = new EditingSession();
    session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const points = [{ time: 2.5, x: 0.3, y: 0.6 }];
    const zoom = await executeEditingTool("apply_auto_zoom", { clipId, points }, session);
    expect(zoom.ok, zoom.summary).toBe(true);
    const result = await executeEditingTool("add_keyframe", { clipId, property: "opacity", time: 0.1, value: 0.8, easing: "linear" }, session);
    expect(result.ok, result.summary).toBe(true);
    const original = mediaTrack(session.getProject()).clips[0];
    const transferred = mediaTrack(createPortableEdit(session.getProject()).project).clips[0];
    expect(transferred.keyframes).toEqual(original.keyframes);
    expect(transferred.keyframes.some(key => key.property === "scale.x" && typeof key.value === "number" && key.value > 1)).toBe(true);
    expect(transferred.metadata?.autoZoom).toBeUndefined();
    expect(original.metadata?.autoZoom).toMatchObject({ points });
  });

  describe("large project discovery", () => {
    async function projectSession(count: number) {
      const session = new EditingSession();
      session.beginTransaction();
      await addFixtureClip(session);
      const project = session.getProject();
      const track = mediaTrack(project);
      const clips = Array.from({ length: count }, (_, i) => ({
        ...track.clips[0], id: `take-${i}`, startTime: i, duration: 1,
        mediaId: i === count - 1 ? "final-source" : "source-video",
      }));
      const tracks = Array.from({ length: 101 }, (_, i) =>
        i === 100 ? { ...track, clips } : { ...track, id: `empty-${i}`, clips: [] });
      const items = Array.from({ length: 51 }, (_, i) => ({ ...project.mediaLibrary.items[0], id: `source-${i}` }));
      vi.spyOn(session, "getProject").mockReturnValue({
        ...project, timeline: { ...project.timeline, tracks }, mediaLibrary: { items },
      });
      return session;
    }

    it("looks up deep clips and adjacent cuts without sending an entire project", async () => {
      const session = await projectSession(6000);
      const read = (args: Record<string, unknown>) => executeEditingTool("list_clips", args, session);
      const first = await read({});
      expect(first.data).toHaveLength(50);
      expect(first.nextOffset).toBe(50);
      const last = await read({ trackIndex: 100, offset: 5900, limit: 100 });
      expect(last.nextOffset).toBeNull();
      expect(last.data).toHaveLength(100);
      expect(last.data).toContainEqual(expect.objectContaining({ id: "take-5999", trackIndex: 100 }));
      expect(await read({ offset: 6000 })).toMatchObject({ data: [], nextOffset: null });
      expect(await read({ mediaId: "final-source" })).toMatchObject({ data: [{ id: "take-5999" }], nextOffset: null });
      const cuts = (args: Record<string, unknown>) => executeEditingTool("get_transition_options", args, session);
      expect(data(await cuts({ offset: 5997, limit: 1 }))).toMatchObject({
        total: 5999, nextOffset: 5998, pairs: [{ clipAId: "take-5997", clipBId: "take-5998" }],
      });
      expect(data(await cuts({ offset: 5998, limit: 1 }))).toMatchObject({
        total: 5999, nextOffset: null, pairs: [{ clipAId: "take-5998", clipBId: "take-5999" }],
      });
      expect(data(await cuts({ clipId: "take-5998", limit: 1 }))).toMatchObject({ total: 2, nextOffset: 1 });
    });

    it("pages pending title edits before commit and keeps the original IDs", async () => {
      const session = new EditingSession();
      session.beginTransaction();
      const first = await session.createTextOverlay({ text: "Title", startSec: 0, durationSec: 2 });
      const last = await session.createTextOverlay({ text: "Credit", startSec: 3, durationSec: 1 });
      const read = (offset: number) => executeEditingTool("list_text_clips", { offset, limit: 1 }, session);
      expect(await read(0)).toMatchObject({ data: [{ id: first.id, text: "Title" }], nextOffset: 1 });
      expect(await read(1)).toMatchObject({ data: [{ id: last.id, text: "Credit" }], nextOffset: null });
      expect(useProjectStore.getState().project.textClips ?? []).toEqual([]);
    });

    it("orders cuts without reordering the draft and excludes locked tracks and gaps", async () => {
      const session = await projectSession(6);
      const project = session.getProject();
      const track = project.timeline.tracks[100];
      const clips = [...track.clips].reverse().filter((clip) => clip.id !== "take-2");
      const tracks = [{ ...track, id: "locked", locked: true }, { ...track, clips }];
      vi.mocked(session.getProject).mockReturnValue({ ...project, timeline: { ...project.timeline, tracks } });
      const page = data(await executeEditingTool("get_transition_options", { offset: 1, limit: 2 }, session));
      expect(page).toMatchObject({
        total: 3, nextOffset: null,
        pairs: [{ clipAId: "take-3", clipBId: "take-4" }, { clipAId: "take-4", clipBId: "take-5" }],
      });
      expect(clips[0].id).toBe("take-5");
    });

    it("keeps source and track identifiers stable and rejects ambiguous bounds", async () => {
      const session = await projectSession(1);
      expect(await executeEditingTool("list_media", {}, session)).toMatchObject({ nextOffset: 50 });
      expect(await executeEditingTool("list_media", { offset: 50 }, session))
        .toMatchObject({ data: [{ id: "source-50" }], nextOffset: null });
      expect(await executeEditingTool("list_tracks", { offset: 100 }, session))
        .toMatchObject({ data: [{ index: 100, clipCount: 1 }], nextOffset: null });
      for (const name of ["list_clips", "list_media", "list_tracks", "list_text_clips", "get_transition_options"]) {
        for (const args of [{ offset: -1 }, { offset: 1.5 }, { offset: 2 ** 53 }, { limit: 0 }, { limit: 5.1 }, { limit: 101 }]) {
          expect((await executeEditingTool(name, args, session)).ok).toBe(false);
        }
      }
      expect((await executeEditingTool("list_clips", { trackIndex: 0.5 }, session)).ok).toBe(false);
    });

    it.each(["openai", "anthropic"] as const)("delivers a usable continuation in the %s agent loop", async (provider) => {
      type Tool = { name: string; description: string; parameters?: EditSchema; input_schema?: EditSchema };
      const tools = editingToolDefs(provider);
      const defs = tools.map((t) => provider === "openai" ? (t as { function: Tool }).function : t as Tool);
      for (const name of ["list_clips", "list_media", "list_tracks", "list_text_clips", "get_transition_options"]) {
        const tool = defs.find((t) => t.name === name)!;
        const properties = (tool.parameters ?? tool.input_schema)!.properties!;
        expect(properties.offset.maximum).toBe(Number.MAX_SAFE_INTEGER);
        expect(properties.limit.maximum).toBe(100);
        expect(tool.description).toContain("nextOffset");
      }
      const session = new EditingSession();
      let step = 0;
      const llm: LLMClient = { complete: async ({ messages }) => {
        const previous = messages.at(-1);
        const result = previous?.role === "tool" ? JSON.parse(previous.results[0].content as string) : undefined;
        if (++step === 1) {
          return { text: "", stopReason: "tool_use", toolUses: [{ id: "first", name: "list_media", input: { limit: 1 } }] };
        }
        if (step === 2) {
          expect(result).toMatchObject({ data: [{ id: "source-video" }], nextOffset: 1 });
          return { text: "", stopReason: "tool_use", toolUses: [{ id: "second", name: "list_media", input: { offset: result.nextOffset, limit: 1 } }] };
        }
        expect(result).toMatchObject({ data: [{ id: "second-video" }], nextOffset: null });
        return { text: "Two sources.", stopReason: "end_turn", toolUses: [] };
      } };
      const { project } = useProjectStore.getState();
      const [first] = project.mediaLibrary.items;
      useProjectStore.setState({ project: { ...project, mediaLibrary: { items: [first, { ...first, id: "second-video" }] } } });
      await runTurn({ host: session, llm, tools, system: EDITING_SYSTEM, messages: [{ role: "user", content: "List two sources" }], execute: executeEditingTool, atomic: true });
      expect(step).toBe(3);
    });
  });

  describe("agent export review", () => {
    beforeEach(() => {
      useUIStore.getState().closeModal();
      useUIStore.getState().setExportState({ isExporting: false, progress: 0, phase: "idle" });
    });
    it.each(["openai", "anthropic"] as const)("lists safe export options to %s without file access", async (provider) => {
      type Tool = { name: string; parameters?: EditSchema; input_schema?: EditSchema };
      const tools = editingToolDefs(provider).map((def) => (def as { function?: Tool }).function ?? def as Tool);
      const tool = tools.find((entry) => entry.name === "open_export")!;
      const schema = (tool.parameters ?? tool.input_schema)!;
      expect(schema.properties?.bitrateMode?.enum).toContain("vbr2");
      expect(schema.properties).not.toHaveProperty("outputPath");
      expect(schema.properties).not.toHaveProperty("overwrite");
      expect(editingToolReadOnly("get_export_options")).toBe(true);
      expect(editingToolReadOnly("open_export")).toBe(false);
      const session = new EditingSession();
      session.beginTransaction();
      const catalog = data(await executeEditingTool("get_export_options", {}, session));
      expect(catalog.platform).toBe("web");
      const presets = catalog.presets as Array<{ kind: string; id: string }>;
      expect(presets.length).toBeGreaterThan(0);
      expect(presets.length).toBeLessThanOrEqual(12);
      expect(presets.every((preset) => preset.kind === "video")).toBe(true);
      expect((await executeEditingTool("get_export_options", { offset: 0.25 }, session)).ok).toBe(false);
      expect(useUIStore.getState().activeModal).toBeNull();
    });

    it("applies edits and presents exactly the prepared export after commit", async () => {
      const session = new EditingSession();
      const txn = session.beginTransaction();
      await addFixtureClip(session);
      const settings = { format: "mp4", width: 1280, height: 720, frameRate: 24, bitrateKbps: 5400, bitrateMode: "cbr" };
      const result = data(await executeEditingTool("open_export", settings, session));
      expect(result).toMatchObject({ ...settings, codec: "h264" });
      expect(useUIStore.getState().activeModal).toBeNull();
      await session.commitTransaction(txn, "Set up preview export");
      expect(useUIStore.getState()).toMatchObject({
        activeModal: "export", exportState: { isExporting: false },
        modalData: { exportSettings: { width: 1280, height: 720, frameRate: 24, bitrate: 5400, bitrateMode: "cbr", maxBitrate: 5400 } },
      });
      expect(useProjectStore.getState().project.timeline.duration).toBeGreaterThan(0);
      useUIStore.getState().closeModal();
      expect(useUIStore.getState().modalData).toBeNull();
    });

    it("resolves the encoder from the requested container and discards a rolled-back request", async () => {
      const session = new EditingSession();
      const txn = session.beginTransaction();
      await addFixtureClip(session);
      expect(data(await executeEditingTool("open_export", { format: "webm" }, session))).toMatchObject({ format: "webm", codec: "vp9" });
      await session.rollbackTransaction();
      await session.commitTransaction(txn, "No export");
      expect(useUIStore.getState().activeModal).toBeNull();
    });

    it("rejects unsupported encoders, invalid sizes and paths before showing the dialog", async () => {
      const session = new EditingSession();
      const txn = session.beginTransaction();
      await addFixtureClip(session);
      for (const args of [{ outputPath: "/tmp/movie.mp4" }, { overwrite: true }, { format: "mp4", codec: "vp9" },
        { width: 47.5 }, { presetId: "not-a-real-preset" }, { presetId: "wav" }, { maxBitrateKbps: 16000 },
        { bitrateKbps: 5000, codec: "av1" }, { bitrateMode: "vbr2" }, { maxBitrateKbps: 4000, bitrateKbps: 8000 }]) {
        expect((await executeEditingTool("open_export", args, session)).ok, JSON.stringify(args)).toBe(false);
      }
      await session.commitTransaction(txn, "Only timeline changes");
      expect(useUIStore.getState().activeModal).toBeNull();
    });

    it("uses the requested average even when a preset supplied the other settings", async () => {
      const session = new EditingSession();
      const txn = session.beginTransaction();
      await addFixtureClip(session);
      const request = { presetId: "1080p-60", bitrateKbps: 8400 };
      expect(data(await executeEditingTool("open_export", request, session))).toMatchObject({
        width: 1920, height: 1080, frameRate: 60, bitrateKbps: 8400, bitrateMode: "vbr1",
      });
      await session.commitTransaction(txn, "Prepare a preset");
      expect(useUIStore.getState().modalData?.exportSettings?.rateControl).toBe("vbr");
      useUIStore.getState().closeModal();
    });

    it("discards a stopped export request without changing the project", async () => {
      const controller = new AbortController();
      const session = new EditingSession(controller.signal);
      const txn = session.beginTransaction();
      const original = useProjectStore.getState().project;
      await addFixtureClip(session);
      expect((await executeEditingTool("open_export", { presetId: "mp4" }, session)).ok).toBe(true);
      controller.abort();
      await expect(session.commitTransaction(txn, "Stop")).rejects.toThrow(/cancelled/i);
      await session.rollbackTransaction();
      expect(useProjectStore.getState().project).toBe(original);
      expect(useUIStore.getState().activeModal).toBeNull();
    });

    it("refuses to replace an export that started during approval", async () => {
      const session = new EditingSession();
      const txn = session.beginTransaction();
      expect((await executeEditingTool("open_export", {}, session)).ok).toBe(true);
      useUIStore.getState().setExportState({ isExporting: true, progress: 11, phase: "encoding" });
      await expect(session.commitTransaction(txn, "Busy")).rejects.toThrow(/export/i);
      expect(useUIStore.getState().activeModal).toBeNull();
      useUIStore.getState().setExportState({ isExporting: false, progress: 0, phase: "idle" });
    });

    it("keeps a no-argument request on the manual dialog", async () => {
      const session = new EditingSession();
      const txn = session.beginTransaction();
      expect((await executeEditingTool("open_export", {}, session)).ok).toBe(true);
      await session.commitTransaction(txn, "Manual review");
      expect(useUIStore.getState()).toMatchObject({ activeModal: "export", modalData: null });
      useUIStore.getState().closeModal();
    });
  });

  it.each(["openai", "anthropic"] as const)("publishes volume and pan lanes to %s", (provider) => {
    type Tool = { name: string; parameters?: EditSchema; input_schema?: EditSchema };
    const tools = editingToolDefs(provider).map((def) => (def as { function?: Tool }).function ?? def as Tool);
    const tool = tools.find(tool => tool.name === "add_audio_automation")!;
    expect(editingToolReadOnly(tool.name)).toBe(false);
    const params = (tool.parameters ?? tool.input_schema)?.properties;
    expect(params?.lane.enum).toEqual(["volume", "pan"]);
    expect(params?.points.maxItems).toBe(2000);
    expect(params?.points.items?.required).toEqual(["time", "value"]);
  });

  it("renders a pending audio graph and samples its easing before approving it", async () => {
    const session = new EditingSession();
    const transaction = session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    for (const [property, time, value] of [
      ["pan", 0, -1], ["pan", 2, 1], ["volume", 0, 0.5], ["volume", 2, 1],
    ] as const) {
      const result = await executeEditingTool("add_keyframe", { clipId, property, time, value, easing: "ease-in" }, session);
      expect(result.ok, result.summary).toBe(true);
    }
    const sampled = await executeEditingTool("sample_keyframes", { clipId, times: [1], includeAudio: true }, session);
    expect(data(sampled)).toMatchObject({ samples: [{ values: { pan: -0.5, volume: 0.625 }, audio: { pan: -0.5, volume: 0.625 } }] });
    await session.commitTransaction(transaction, "Animate audio");
    expect(useProjectStore.getState().getClip(String(clipId))?.keyframes).toHaveLength(4);
    await useProjectStore.getState().undo();
    expect(useProjectStore.getState().getClip(String(clipId))).toBeUndefined();
  });

  it("keeps stereo movement and gain in one reversible draft and reads both before commit", async () => {
    const session = new EditingSession();
    const transaction = session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const volume = [{ time: 1, value: 0.25 }];
    const pan = [{ time: 0, value: -1 }, { time: 3, value: 1 }];
    const write = (args: Record<string, unknown>) => executeEditingTool("add_audio_automation", { clipId, ...args }, session);
    expect((await write({ points: volume })).ok).toBe(true);
    expect((await write({ lane: "pan", points: pan })).ok).toBe(true);
    expect((await write({ lane: "pan", points: [{ time: 1, value: 1.1 }] })).ok).toBe(false);
    expect(data(await executeEditingTool("get_clip", { clipId }, session))).toMatchObject({ automation: { volume, pan } });
    expect(useProjectStore.getState().getClip(String(clipId))).toBeUndefined();
    expect(data(await executeEditingTool("sample_keyframes", { clipId, times: [1.5], includeAudio: true }, session)))
      .toMatchObject({ samples: [{ time: 1.5, audio: { volume: 0.25, pan: 0 } }] });
    await session.commitTransaction(transaction, "Automate pan");
    expect(useProjectStore.getState().getClip(String(clipId))?.automation).toEqual({ volume, pan });
    await useProjectStore.getState().undo();
    expect(useProjectStore.getState().getClip(String(clipId))).toBeUndefined();
  });

  it.each(["openai", "anthropic"] as const)("offers read-only overlay inspection to %s", (provider) => {
    type Tool = { name: string; parameters?: EditSchema; input_schema?: EditSchema };
    const tools = editingToolDefs(provider).map((def) => (def as { function?: Tool }).function ?? def as Tool);
    const overlay = tools.find(tool => tool.name === "list_overlays")!;
    expect(editingToolReadOnly(overlay.name)).toBe(true);
    const properties = (overlay.parameters ?? overlay.input_schema)?.properties;
    expect(properties?.timeSec.minimum).toBe(0);
    expect(properties?.limit.maximum).toBe(100);
  });

  it.each(["openai", "anthropic"] as const)("offers read-only render status to %s without exposing cache mutations", (provider) => {
    type Tool = { name: string; parameters?: EditSchema; input_schema?: EditSchema };
    const tools = editingToolDefs(provider).map((def) => (def as { function?: Tool }).function ?? def as Tool);
    const status = tools.find((tool) => tool.name === "get_render_status")!;
    expect(editingToolReadOnly(status.name)).toBe(true);
    expect((status.parameters ?? status.input_schema)?.properties?.limit.maximum).toBe(100);
    expect(tools.some((tool) => ["render_in_to_out", "delete_render_files"].includes(tool.name))).toBe(false);
  });

  it("pages live ranges, respects half-open time boundaries and leaves history untouched", async () => {
    const session = new EditingSession();
    const txn = session.beginTransaction();
    const segments = Array.from({ length: 120 }, (_, i) => ({
      start: i, end: i + 1, level: "cached" as const, reasons: [],
    }));
    const live = vi.spyOn(renderCacheService, "getStatus").mockReturnValue({
      segments, rendering: false, frameCount: 1, bytes: 1, budgetBytes: 100, cachedRanges: [],
    });
    try {
      const query = async (args: Record<string, number>) => data(await executeEditingTool("get_render_status", args, session));
      const first = await query({});
      expect(first).toMatchObject({ source: "live", total: 120, nextOffset: 50, segments: segments.slice(0, 50) });
      expect(await query({ fromSec: 98, toSec: 100.5, offset: 1, limit: 2 })).toMatchObject({
        total: 3, segments: segments.slice(99, 101), nextOffset: null,
      });
      expect(await query({ fromSec: 119, toSec: 120 })).toMatchObject({ total: 1, segments: segments.slice(-1) });
      expect(await query({ fromSec: 120 })).toMatchObject({ total: 0, segments: [] });
      await session.commitTransaction(txn, "Read render status");
      expect(session.committed).toBe(false);
    } finally {
      live.mockRestore();
    }
  });

  it("estimates pending effects without borrowing cached frames from the live project", async () => {
    const session = new EditingSession();
    session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const live = vi.spyOn(renderCacheService, "getStatus");
    try {
      expect(data(await executeEditingTool("get_render_status", {}, session))).toMatchObject({ source: "draft", segments: [] });
      data(await executeEditingTool("add_video_effect", { clipId, effectType: "grain", params: { amount: 0.29, size: 1 } }, session));
      const status = data(await executeEditingTool("get_render_status", {}, session));
      expect(status).toMatchObject({ source: "draft", total: 1, segments: [{ start: 0, end: 10, level: "light" }] });
      expect(live).not.toHaveBeenCalled();
    } finally {
      live.mockRestore();
    }
  });

  it("rejects malformed requests and refuses to read a replacement project's cache", async () => {
    const session = new EditingSession();
    session.beginTransaction();
    for (const args of [{ fromSec: 4, toSec: 4 }, { offset: 0.5 }, { limit: 101 }, { limit: 1.5 }, { offset: -1 }, { unknown: 1 }]) {
      expect((await executeEditingTool("get_render_status", args, session)).ok).toBe(false);
    }
    useProjectStore.getState().createNewProject("Replacement");
    const status = await executeEditingTool("get_render_status", {}, session);
    expect(status.error?.message).toContain("project changed");
  });

  it.each(["openai", "anthropic"] as const)("advertises actual effect keys and ranges to %s", (provider) => {
    type Definition = { name: string; description: string; parameters: EditSchema; input_schema: EditSchema };
    const tools = editingToolDefs(provider).map((definition) => provider === "openai" ? (definition as { function: Definition }).function : definition as Definition);
    for (const name of ["add_video_effect", "update_video_effect"]) {
      const tool = tools.find((definition) => definition.name === name)!;
      const schema = provider === "openai" ? tool.parameters : tool.input_schema;
      expect(schema.properties!.params.properties!.amount.type).toBe("number");
      expect(schema.properties!.params.additionalProperties).toBe(false);
      expect(tool.description).toContain("vignette: amount (0..1)");
      expect(schema.properties!.params.properties!.type.enum).toEqual(["gaussian", "box", "motion"]);
      expect(tool.description).toContain("type (gaussian | box | motion)");
      expect(tool.description).not.toContain("list_motion_shaders");
    }
    expect(EDITING_SYSTEM).toContain("mediaId is not a clipId");
  });

  it("publishes the same per-effect schemas used by validation", async () => {
    const session = new EditingSession(); session.beginTransaction();
    expect(data(await executeEditingTool("get_capabilities", {}, session)).videoEffectParams).toEqual(VIDEO_EDIT_PARAM_SCHEMAS);
  });

  it("adds and trims library media in a complete AI turn using returned stable IDs, with undo/redo", async () => {
    const before = createPortableEdit(useProjectStore.getState().getFullProject());
    let step = 0;
    const llm: LLMClient = { complete: async ({ messages }) => {
      const previous = messages.at(-1);
      const result = previous?.role === "tool" ? JSON.parse(previous.results[0].content as string) : undefined;
      const calls = [
        { name: "list_media", input: {} },
        { name: "add_track", input: { trackType: "video" } },
        { name: "add_clip", input: { trackId: result?.data?.trackId, mediaId: "source-video", startTime: 0 } },
        { name: "trim_clip", input: { clipId: result?.data?.clipId, inPoint: 2, outPoint: 7 } },
      ];
      const call = calls[step++];
      return { text: call ? "" : "Trimmed to five seconds.", stopReason: call ? "tool_use" : "end_turn", toolUses: call ? [{ id: `call-${step}`, ...call }] : [] };
    } };
    const result = await runTurn({ host: new EditingSession(), llm, tools: editingToolDefs("openai"), system: EDITING_SYSTEM, messages: [{ role: "user", content: "Trim the uploaded video to seconds 2–7" }], execute: executeEditingTool, atomic: true });
    expect(result.committed).toBe(true);
    const after = createPortableEdit(useProjectStore.getState().getFullProject());
    expect(after.project.timeline.tracks.flatMap((track) => track.clips)).toEqual([expect.objectContaining({ mediaId: "source-video", inPoint: 2, outPoint: 7, duration: 5 })]);
    await useProjectStore.getState().undo();
    expect(createPortableEdit(useProjectStore.getState().getFullProject())).toEqual(before);
    await useProjectStore.getState().redo();
    expect(createPortableEdit(useProjectStore.getState().getFullProject())).toEqual(after);
  });

  it("inserts a source range directly and returns both clip IDs when cut", async () => {
    const session = new EditingSession(); const transaction = session.beginTransaction();
    const { trackId } = data(await executeEditingTool("add_track", { trackType: "video" }, session));
    const added = data(await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 4, inPoint: 2, outPoint: 8 }, session));
    expect(added).toMatchObject({ clipId: expect.any(String), inPoint: 2, outPoint: 8, duration: 6 });
    const split = data(await executeEditingTool("split_clip", { clipId: added.clipId, time: 7 }, session));
    expect(split.clipIds).toEqual(mediaTrack(session.getProject()).clips.map((clip) => clip.id));
    expect(split.clipIds).toHaveLength(2);
    await session.commitTransaction(transaction, "Cut imported video");
    expect(mediaTrack(useProjectStore.getState().project).clips.map((clip) => [clip.inPoint, clip.outPoint, clip.duration])).toEqual([[2, 5, 3], [5, 8, 3]]);
  });

  it("finds transition pairs in draft timeline order and normalizes reversed IDs and long durations", async () => {
    const session = new EditingSession(); const txn = session.beginTransaction();
    const { trackId } = data(await executeEditingTool("add_track", { trackType: "video" }, session));
    const a = data(await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 0, outPoint: 2 }, session));
    const b = data(await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 2, outPoint: 0.3 }, session));
    const project = session.getProject();
    session.replaceDraft({ ...project, timeline: { ...project.timeline, tracks: project.timeline.tracks.map((track) => ({ ...track, clips: [...track.clips].reverse() })) } });
    const options = data(await executeEditingTool("get_transition_options", { clipId: a.clipId }, session));
    expect(options.pairs).toEqual([expect.objectContaining({ clipAId: a.clipId, clipBId: b.clipId, maxDuration: 0.3, cutTime: 2 })]);
    const result = await executeEditingTool("add_transition", { clipAId: b.clipId, clipBId: a.clipId, transitionType: "crossfade", duration: 1 }, session);
    expect(data(result)).toMatchObject({ clipAId: a.clipId, clipBId: b.clipId, duration: 0.3, requestedDuration: 1, reordered: true });
    expect(result.summary).toContain("shortened");
    expect(mediaTrack(session.getProject()).clips.map((clip) => clip.startTime)).toEqual([2, 0]);
    await session.commitTransaction(txn, "Transition");
    expect(mediaTrack(useProjectStore.getState().project).transitions).toEqual([expect.objectContaining({ clipAId: a.clipId, clipBId: b.clipId, duration: 0.3 })]);
  });

  it.each(["gap", "overlap", "different-track", "missing", "same-clip"])("rejects a %s pair without moving or mutating any clip", async (kind) => {
    const session = new EditingSession(); session.beginTransaction();
    const { trackId } = data(await executeEditingTool("add_track", { trackType: "video" }, session));
    const a = data(await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 0, outPoint: 2 }, session));
    const otherTrack = kind === "different-track" ? data(await executeEditingTool("add_track", { trackType: "video" }, session)).trackId : trackId;
    const b = data(await executeEditingTool("add_clip", { trackId: otherTrack, mediaId: "source-video", startTime: kind === "gap" ? 4 : kind === "overlap" ? 1 : 2, outPoint: 2 }, session));
    const before = createPortableEdit(session.getProject());
    const result = await executeEditingTool("add_transition", { clipAId: a.clipId, clipBId: kind === "missing" ? "missing" : kind === "same-clip" ? a.clipId : b.clipId, transitionType: "crossfade", duration: 1 }, session);
    expect(result).toMatchObject({ ok: false, error: { recoverable: true } });
    expect(createPortableEdit(session.getProject())).toEqual(before);
    if (kind === "gap") expect(result.error?.message).toContain("2s gap");
    if (kind === "overlap") expect(result.error?.message).toContain("overlap by 1s");
  });

  it("does not classify partially applied presets as mutation-free corrections", async () => {
    const session = new EditingSession(); session.beginTransaction();
    const { clipId, trackId } = await addFixtureClip(session);
    const b = data(await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 12, outPoint: 2 }, session));
    const result = await executeEditingTool("apply_edit_preset", { clipId, nextClipId: b.clipId, preset: { format: "openreel-preset", version: 1, name: "Look and cut", effects: [{ id: "effect", type: "brightness", params: { value: 0.1 }, enabled: true }], transition: { type: "crossfade", duration: 1, params: {} } } }, session);
    expect(result).toMatchObject({ ok: false, error: { recoverable: false } });
  });

  it("repairs a rejected transition in the same atomic turn and commits one undoable edit", async () => {
    const before = createPortableEdit(useProjectStore.getState().getFullProject());
    let step = 0, trackId: unknown, a: unknown, b: unknown, retryOf: unknown;
    const events: AgentEvent[] = [];
    const llm: LLMClient = { complete: async ({ messages }) => {
      expect(useProjectStore.getState().project.timeline.tracks.flatMap((track) => track.clips)).toHaveLength(0);
      const previous = messages.at(-1);
      const result = previous?.role === "tool" ? JSON.parse(previous.results[0].content as string) : undefined;
      if (step === 1) trackId = result.data.trackId;
      if (step === 2) a = result.data.clipId;
      if (step === 3) b = result.data.clipId;
      if (step === 4) { expect(result.error.code).toBe("TRANSITION_NOT_ADJACENT"); retryOf = result.error.retryOf; }
      const calls = [
        { name: "add_track", input: { trackType: "video" } },
        { name: "add_clip", input: { trackId, mediaId: "source-video", startTime: 0, outPoint: 2 } },
        { name: "add_clip", input: { trackId, mediaId: "source-video", startTime: 4, outPoint: 2 } },
        { name: "add_transition", input: { clipAId: a, clipBId: b, transitionType: "crossfade", duration: 1 } },
        { name: "move_clip", input: { clipId: b, startTime: 2 } },
        { name: "get_transition_options", input: { clipId: a } },
        { name: "add_transition", input: { clipAId: a, clipBId: b, transitionType: "crossfade", duration: 1, retryOf } },
      ];
      const call = calls[step++];
      return { text: call ? "" : "Joined the clips and added the transition.", stopReason: call ? "tool_use" : "end_turn", toolUses: call ? [{ id: `call-${step}`, ...call }] : [] };
    } };
    const result = await runTurn({ host: new EditingSession(), llm, tools: editingToolDefs("openai"), system: EDITING_SYSTEM, messages: [{ role: "user", content: "Join two two-second cuts and add a transition" }], execute: executeEditingTool, atomic: true, onEvent: (event) => events.push(event) });
    expect(result.committed).toBe(true);
    expect(events).toContainEqual({ type: "tool_recovered", callIds: ["call-4"], repairedBy: "call-7" });
    const after = createPortableEdit(useProjectStore.getState().getFullProject());
    expect(mediaTrack(after.project).clips.map((clip) => clip.startTime)).toEqual([0, 2]);
    expect(mediaTrack(after.project).transitions).toHaveLength(1);
    await useProjectStore.getState().undo(); expect(createPortableEdit(useProjectStore.getState().getFullProject())).toEqual(before);
    await useProjectStore.getState().redo(); expect(createPortableEdit(useProjectStore.getState().getFullProject())).toEqual(after);
  });

  it("commits the reported vignette intensity call as amount and supports updating it", async () => {
    const session = new EditingSession(); const transaction = session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const params = { intensity: 0.3 };
    const { effectId } = data(await executeEditingTool("add_video_effect", { clipId, effectType: "vignette", params }, session));
    expect(effectId).toEqual(expect.any(String));
    expect(params).toEqual({ intensity: 0.3 });
    expect(mediaTrack(session.getProject()).clips[0].effects[0].params).toEqual({ amount: 30 });
    data(await executeEditingTool("update_video_effect", { clipId, effectId, params: { intensity: 0.5, feather: 0.7 } }, session));
    await session.commitTransaction(transaction, "Vignette");
    expect(mediaTrack(createPortableEdit(useProjectStore.getState().getFullProject()).project).clips[0].effects[0]).toMatchObject({ type: "vignette", params: { amount: 0.5, feather: 0.7 } });
  });

  it.each([
    { intensity: 2 }, { intensity: "0.3" }, { intensity: 0.3, amount: 0.8 }, { amount: 0.3, unknown: 1 },
  ])("rejects invalid or conflicting effect parameters before mutation: %j", async (params) => {
    const session = new EditingSession(); session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const result = await executeEditingTool("add_video_effect", { clipId, effectType: "vignette", params }, session);
    expect(result.ok).toBe(false);
    expect(mediaTrack(session.getProject()).clips[0].effects).toHaveLength(0);
  });

  it.each([
    ["brightness", { value: 0.2 }, { value: 20 }], ["blur", { radius: 3, type: "gaussian", angle: 45 }, { radius: 3, type: "gaussian", angle: 45 }], ["grain", { amount: 0.2, size: 1, colored: false }, { amount: 20, size: 1, colored: false }],
  ])("adds and updates supported %s parameters without breaking portable edits", async (effectType, params, runtime) => {
    const before = createPortableEdit(useProjectStore.getState().getFullProject());
    const session = new EditingSession(); const transaction = session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const { effectId } = data(await executeEditingTool("add_video_effect", { clipId, effectType, params }, session));
    data(await executeEditingTool("update_video_effect", { clipId, effectId, params }, session));
    expect(mediaTrack(session.getProject()).clips[0].effects[0].params).toEqual(runtime);
    expect(data(await executeEditingTool("get_clip", { clipId }, session)).effects).toEqual([expect.objectContaining({ params })]);
    await session.commitTransaction(transaction, "Effect");
    const after = createPortableEdit(useProjectStore.getState().getFullProject());
    expect(mediaTrack(after.project).clips[0].effects[0].params).toEqual(params);
    await useProjectStore.getState().undo(); expect(createPortableEdit(useProjectStore.getState().getFullProject())).toEqual(before);
    await useProjectStore.getState().redo(); expect(createPortableEdit(useProjectStore.getState().getFullProject())).toEqual(after);
  });

  it("keeps runtime strength when a normalized partial update changes only grain size", async () => {
    const session = new EditingSession(); session.beginTransaction();
    const { clipId } = await addFixtureClip(session);
    const { effectId } = data(await executeEditingTool("add_video_effect", { clipId, effectType: "grain", params: { amount: 0.29, size: 1 } }, session));
    const params = { size: 2 };
    data(await executeEditingTool("update_video_effect", { clipId, effectId, params }, session));
    expect(params).toEqual({ size: 2 });
    expect(mediaTrack(session.getProject()).clips[0].effects[0].params).toEqual({ amount: 29, size: 2 });
    expect(data(await executeEditingTool("get_clip", { clipId }, session)).effects).toEqual([expect.objectContaining({ params: { amount: 0.29, size: 2 } })]);
  });

  it("retains strict validation and locked-track protection for effect updates and new clips", async () => {
    const session = new EditingSession(); session.beginTransaction();
    const { clipId, trackId } = await addFixtureClip(session);
    const { effectId } = data(await executeEditingTool("add_video_effect", { clipId, effectType: "vignette", params: { amount: 0.3 } }, session));
    expect((await executeEditingTool("update_video_effect", { clipId, effectId, params: { intensity: 2 } }, session)).ok).toBe(false);
    expect((await executeEditingTool("add_video_effect", { clipId, effectType: "blur", params: { intensity: 0.3 } }, session)).ok).toBe(false);
    expect((await executeEditingTool("add_video_effect", { clipId, effectType: "blur", params: { type: "script" } }, session)).ok).toBe(false);
    expect((await executeEditingTool("add_video_effect", { clipId, effectType: "grain", params: { type: "gaussian" } }, session)).ok).toBe(false);
    await session.applyAction({ type: "track/lock", id: crypto.randomUUID(), timestamp: Date.now(), params: { trackId, locked: true } });
    expect((await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 10 }, session)).ok).toBe(false);
    expect((await executeEditingTool("update_video_effect", { clipId, effectId, params: { intensity: 0.5 } }, session)).ok).toBe(false);
    expect(mediaTrack(session.getProject()).clips).toHaveLength(1);
    expect(mediaTrack(session.getProject()).clips[0].effects[0].params).toEqual({ amount: 30 });
  });

  it.each([{ inPoint: 8, outPoint: 2 }, { inPoint: 10 }, { outPoint: 11 }])("rejects invalid source ranges before adding a clip: %j", async (range) => {
    const session = new EditingSession(); session.beginTransaction();
    const { trackId } = data(await executeEditingTool("add_track", { trackType: "video" }, session));
    const result = await executeEditingTool("add_clip", { trackId, mediaId: "source-video", startTime: 0, ...range }, session);
    expect(result.ok).toBe(false);
    expect(session.getProject().timeline.tracks.find((track) => track.id === trackId)!.clips).toHaveLength(0);
  });
});
