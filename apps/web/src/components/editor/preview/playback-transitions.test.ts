import { afterEach, describe, expect, it, vi } from "vitest";
import type { Clip } from "@openreel/core";
import { getTransitionBridge } from "../../../bridges/transition-bridge";
import { getTransitionsAtTime, renderTransitionCanvas, type TrackTransition } from "./canvas-renderers";
import { blendPlaybackTransitions, type PlaybackLayer } from "./playback-transitions";
import { DEFAULT_TRANSFORM } from "./types";

vi.mock("./canvas-renderers", async importOriginal => ({
  ...await importOriginal<typeof import("./canvas-renderers")>(),
  renderTransitionCanvas: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const clip = (id: string, startTime: number, trackId = "v") => ({
  id, trackId, mediaId: id, startTime, duration: 1, inPoint: 0, effects: [], keyframes: [],
}) as unknown as Clip;

const layer = (source: Clip): PlaybackLayer => ({
  clip: source, transform: DEFAULT_TRANSFORM, frame: { id: source.id } as unknown as ImageBitmap,
});

function transition(a: Clip, b?: Clip, edge?: "in" | "out"): TrackTransition {
  return {
    trackIndex: 0, clipA: a, clipB: b,
    info: { transitionId: "fade-" + a.id, clipA: a, clipB: b ?? null, edge, progress: 0.5 },
  };
}

const blank = () => document.createElement("canvas");

describe("track transitions in playback", () => {
  it("resolves only visible tracks, keeps the original indices and takes one transition per track", () => {
    const bridge = getTransitionBridge();
    vi.spyOn(bridge, "isInitialized").mockReturnValue(true);
    const tracks = ["top", "hidden", "bottom"].map(id => ({
      id, type: "video", hidden: id === "hidden", clips: [clip(id + "-a", 0, id), clip(id + "-b", 1, id)],
    }));
    const query = vi.spyOn(bridge, "getTransitionsForTrack").mockImplementation(id =>
      ["first", "second"].map(n => ({
        id: id + "-" + n, type: "crossfade" as const, clipAId: id + "-a", clipBId: id + "-b",
        duration: 0.5, params: {},
      })),
    );
    vi.spyOn(bridge, "isTimeInTransition").mockReturnValue(true);
    vi.spyOn(bridge, "calculateProgress").mockReturnValue(0.5);
    const byId = new Map(tracks.flatMap(track => track.clips.map(c => [c.id, c] as const)));
    const plan = getTransitionsAtTime(1, tracks, () => true, byId);
    expect(plan.map(t => [t.trackIndex, t.info.transitionId])).toEqual([[0, "top-first"], [2, "bottom-first"]]);
    expect(query).not.toHaveBeenCalledWith("hidden");
  });

  it("snapshots simultaneous transitions independently and preserves unrelated layers", async () => {
    const shared = { value: "" };
    const releases: Array<() => void> = [];
    vi.mocked(renderTransitionCanvas).mockImplementation(async info => {
      shared.value = info.transitionId;
      return shared as unknown as HTMLCanvasElement;
    });
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...shared, close })));
    const a = clip("a", 0), b = clip("b", 1), c = clip("c", 0, "top"), d = clip("d", 1, "top");
    const inset = layer(clip("inset", 0.5, "inset"));
    const output = await blendPlaybackTransitions(
      [layer(a), layer(b), inset, layer(c), layer(d)], [transition(a, b), transition(c, d)], 1, blank,
      cleanup => releases.push(cleanup),
    );
    expect(output.map(f => f.clip.id)).toEqual(["a", "c", "inset"]);
    expect(output[0].frame).toMatchObject({ value: "fade-a" });
    expect(output[1].frame).toMatchObject({ value: "fade-c" });
    expect(output[2]).toBe(inset);
    expect(close).not.toHaveBeenCalled();
    releases.forEach(cleanup => cleanup());
    expect(close).toHaveBeenCalledTimes(2);
  });

  it.each(["in", "out"] as const)("uses transparency on the correct side for a fade %s", async edge => {
    const frame = layer(clip("a", 0));
    const clear = { id: "clear" } as HTMLCanvasElement;
    const info = transition(frame.clip, undefined, edge);
    vi.mocked(renderTransitionCanvas).mockResolvedValue(clear);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ close: vi.fn() })));
    const out = await blendPlaybackTransitions([frame], [info], 0.5, () => clear, cleanup => cleanup());
    expect(out).toHaveLength(1);
    expect(renderTransitionCanvas).toHaveBeenCalledWith(info.info, ...(
      edge === "in" ? [clear, frame.frame] : [frame.frame, clear]
    ));
  });

  it("does not expose early or expired layers when blending fails", async () => {
    const a = clip("a", 0), b = clip("b", 1);
    const info = transition(a, b);
    const sources = [layer(a), layer(b)];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(renderTransitionCanvas).mockRejectedValue(new Error("device lost"));
    for (const [time, wanted] of [[0.99, 0], [1, 1]] as const) {
      expect(await blendPlaybackTransitions(sources, [info], time, blank, vi.fn())).toEqual([sources[wanted]]);
    }
    expect(await blendPlaybackTransitions([sources[1]], [info], 0.98, blank, vi.fn())).toEqual([]);
    expect(renderTransitionCanvas).toHaveBeenCalledTimes(2);
    expect(await blendPlaybackTransitions(sources, [], 1, blank, vi.fn())).toBe(sources);
  });
});
