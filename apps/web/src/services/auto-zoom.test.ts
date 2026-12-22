import "../test/install-local-storage-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphicsEngine, TitleEngine, type Clip, type Keyframe } from "@openreel/core";
import { DEFAULT_AUTO_ZOOM, isAutoZoomKey } from "@openreel/core/video/auto-zoom";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";
import { createAutoZoomBridge } from "./agent/auto-zoom-bridge";
import { commitAutoZoom, findZoomPoints, readAutoZoom, readZoomFrame } from "./auto-zoom";

const decode = vi.hoisted(() => ({ getFrame: vi.fn(), dispose: vi.fn() }));
vi.mock("@openreel/core", async original => ({
  ...await original<typeof import("@openreel/core")>(),
  initializeMediaEngine: async () => ({
    createExportDecoder: async () => ({ getFrame: decode.getFrame }),
    disposeExportDecoder: decode.dispose,
  }),
}));

const state = () => useProjectStore.getState();
const clip = () => state().getClip("screen")!;
const opacity: Keyframe = { id: "opacity", property: "opacity", time: 1, value: 0.8, easing: "linear" };
const plan = { ...DEFAULT_AUTO_ZOOM, points: [{ time: 2.25, x: 0.3, y: 0.7 }] };
const signal = () => new AbortController().signal;

function pixels(on: boolean) {
  const width = 160, height = 90;
  const data = new Uint8ClampedArray(width * height * 4);
  if (on) {
    for (let y = 59; y < 67; y++)
      for (let x = 43; x < 53; x++) data[(y * width + x) * 4] = 255;
  }
  return { width, height, getContext: () => ({ getImageData: () => ({ data, width, height }) }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  useEngineStore.setState({ titleEngine: new TitleEngine(), graphicsEngine: new GraphicsEngine() });
  state().createNewProject("Zoom tests");
  const { project } = state();
  const trackId = project.timeline.tracks.find(t => t.type === "video")!.id;
  const item: Clip = {
    id: "screen", mediaId: "recording", trackId, startTime: 6, duration: 4, inPoint: 2, outPoint: 6,
    volume: 1, effects: [], audioEffects: [], keyframes: [opacity], metadata: { keep: "yes" },
    transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1, anchor: { x: 0.5, y: 0.5 } },
  };
  state().loadProject({
    ...project, settings: { ...project.settings, width: 640, height: 360, frameRate: 30 },
    timeline: { ...project.timeline, tracks: project.timeline.tracks.map(t => t.id === trackId ? { ...t, clips: [item] } : t) },
    mediaLibrary: { items: [{
      id: "recording", name: "buttons.mp4", type: "video", fileHandle: null,
      blob: Object.assign(new Blob(["video"]), { arrayBuffer: async () => new ArrayBuffer(5) }),
      thumbnailUrl: null, waveformData: null,
      metadata: { width: 640, height: 360, duration: 10, frameRate: 25, codec: "h264", channels: 0, sampleRate: 0, fileSize: 5 },
    }] },
  });
  useUIStore.setState({ effectApplicationClipId: null, exportState: { isExporting: false, progress: 0, phase: "" } });
  useTimelineStore.setState({ playbackLockedReason: null, playbackState: "paused" });
  state().actionHistory.clear();
  decode.getFrame.mockImplementation(async (t: number) => pixels(t >= 4.25));
});

describe("Auto Zoom in the editor", () => {
  it("scans the trimmed source locally, skips missing first frames and never adds history", async () => {
    decode.getFrame.mockResolvedValueOnce(null);
    const scan = await findZoomPoints("screen", signal());
    expect(scan.samples).toBe(32);
    expect(scan.points).toHaveLength(1);
    expect(scan.points[0].time).toBeCloseTo(2.25, 1);
    expect(scan.points[0].x).toBeCloseTo(0.3, 1);
    expect(scan.points[0].y).toBeCloseTo(0.7, 1);
    expect(scan.clipStart).toBe(6);
    expect(decode.getFrame.mock.calls[0][0]).toBeCloseTo(2 + 0.5 / 30);
    expect(decode.getFrame.mock.calls.at(-1)![0]).toBeLessThan(6);
    expect(decode.dispose).toHaveBeenCalledTimes(1);
    expect(state().actionHistory.getUndoStackSize()).toBe(0);
  });

  it("does not connect pictures across a video gap and releases failed decoders", async () => {
    decode.getFrame.mockImplementation(async (t: number) => t > 4 && t < 4.5 ? null : pixels(t > 4));
    expect((await findZoomPoints("screen", signal())).points).toEqual([]);
    decode.getFrame.mockResolvedValue(null);
    await expect(findZoomPoints("screen", signal())).rejects.toThrow(/enough frames/);
    await expect(readZoomFrame("screen", 2, signal())).rejects.toThrow(/pixels/);
    expect(decode.dispose).toHaveBeenCalledTimes(3);
  });

  it("cancels a scan cleanly before the next sample", async () => {
    const controller = new AbortController();
    decode.getFrame.mockImplementationOnce(async () => { controller.abort(); return pixels(false); });
    await expect(findZoomPoints("screen", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(decode.getFrame).toHaveBeenCalledTimes(1);
    expect(decode.dispose).toHaveBeenCalledOnce();
    expect(clip().keyframes).toEqual([opacity]);
  });

  it("persists the editable plan, updates it and undoes each change independently", async () => {
    const result = await commitAutoZoom("screen", plan);
    expect(result).toEqual({ points: 1, keyframes: 16 });
    expect(clip().metadata?.keep).toBe("yes");
    expect(readAutoZoom(clip())).toEqual(plan);
    expect(clip().keyframes.filter(k => !isAutoZoomKey(k))).toEqual([opacity]);
    expect(state().actionHistory.getUndoStackSize()).toBe(1);
    await commitAutoZoom("screen", { ...plan, zoom: 2.8 });
    expect(readAutoZoom(clip())?.zoom).toBe(2.8);
    expect(clip().keyframes).toHaveLength(17);
    await state().undo();
    expect(readAutoZoom(clip())).toEqual(plan);
    await state().undo();
    expect(readAutoZoom(clip())).toBeNull();
    await state().redo();
    expect(readAutoZoom(clip())).toEqual(plan);
    await commitAutoZoom("screen", null);
    expect(clip().metadata).toEqual({ keep: "yes" });
    expect(clip().keyframes).toEqual([opacity]);
    expect(await commitAutoZoom("screen", null)).toEqual({ points: 0, keyframes: 0 });
    expect(state().actionHistory.getUndoStackSize()).toBe(2);
  });

  it("rejects suggestions from another clip, a replaced source or a different project", async () => {
    const bridge = createAutoZoomBridge();
    const { analysisId } = await bridge.suggest("screen");
    await expect(bridge.apply("other", plan, analysisId)).rejects.toThrow(/match/);
    const { project } = state();
    useProjectStore.setState({ project: {
      ...project, mediaLibrary: { items: project.mediaLibrary.items.map(m => ({ ...m, blob: new Blob(["other"]) })) },
    } });
    await expect(bridge.apply("screen", plan, analysisId)).rejects.toThrow(/changed/);
    useProjectStore.setState({ project: { ...project, id: "different" } });
    await expect(bridge.apply("screen", plan, analysisId)).rejects.toThrow(/changed/);
    expect(state().actionHistory.getUndoStackSize()).toBe(0);
  });

  it("shares a decoder for concurrent agent scans and releases the job afterwards", async () => {
    const bridge = createAutoZoomBridge();
    const [first, second] = await Promise.all([bridge.suggest("screen"), bridge.suggest("screen")]);
    expect(first.points).toEqual(second.points);
    expect(decode.getFrame).toHaveBeenCalledTimes(first.samples);
    expect(decode.dispose).toHaveBeenCalledOnce();
    const again = await bridge.suggest("screen");
    expect(decode.getFrame).toHaveBeenCalledTimes(first.samples + again.samples);
    expect(decode.dispose).toHaveBeenCalledTimes(2);
  });

  it("uses forward decode on a reversed clip and reports the clip-local time", async () => {
    const { project } = state();
    useProjectStore.setState({ project: { ...project,
      timeline: { ...project.timeline, tracks: project.timeline.tracks.map(track => ({
        ...track, clips: track.clips.map(item => ({ ...item, reversed: true })),
      })) },
    } });
    const scan = await findZoomPoints("screen", signal());
    const times = decode.getFrame.mock.calls.map(call => call[0]);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(scan.points).toHaveLength(1);
    expect(Math.abs(scan.points[0].time - 1.75)).toBeLessThan(0.15);
  });

  it("does not change locked tracks or interfere with exports", async () => {
    const { project } = state();
    useProjectStore.setState({ project: { ...project,
      timeline: { ...project.timeline, tracks: project.timeline.tracks.map(t => ({ ...t, locked: true })) },
    } });
    await expect(commitAutoZoom("screen", plan)).rejects.toThrow(/Unlock/);
    useProjectStore.setState({ project });
    useUIStore.setState({ exportState: { ...useUIStore.getState().exportState, isExporting: true } });
    await expect(commitAutoZoom("screen", plan)).rejects.toThrow(/export/);
    expect(clip().keyframes).toEqual([opacity]);
  });
});
