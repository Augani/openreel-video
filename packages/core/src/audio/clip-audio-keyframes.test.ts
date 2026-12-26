import { describe, expect, it } from "vitest";
import { keyframeEngine } from "../video/keyframe-engine";
import type { Clip, Keyframe, Track } from "../types/timeline";
import { sampleClipAutomation } from "./clip-automation-sample";
import { resolveClipPanAutomation, resolveClipVolumeAutomation } from "./clip-audio-resolution";

const key = (property: string, time: number, value: number, easing: Keyframe["easing"] = "linear"): Keyframe =>
  ({ id: property + time, property, time, value, easing });
const clip = (keyframes: Keyframe[], extra: Partial<Clip> = {}) => ({
  id: "a", trackId: "v", mediaId: "source", inPoint: 0, outPoint: 5, startTime: 0, duration: 5,
  volume: 1, keyframes, audioEffects: [], effects: [], ...extra,
}) as Clip;
const empty = { tracks: [] };
const lane = (keys: Keyframe[]) => resolveClipVolumeAutomation(clip(keys), empty);
const level = (points: { time: number; value: number }[], time: number) => sampleClipAutomation(points, time, 1).value;

describe("clip audio keyframes in the editing graph", () => {
  it("holds the first key back to zero and the last key through the clip end", () => {
    const points = lane([key("volume", 3, 1), key("audio.volume", 1, 0.5)]);
    expect([0, 1, 2, 3, 4].map(t => level(points, t))).toEqual([0.5, 0.5, 0.75, 1, 1]);
  });

  it("handles holds without ramping and ignores unrelated effect names", () => {
    const points = resolveClipPanAutomation(clip([
      key("pan", 0, -1, "hold"), key("fx:example:pan", 1, 0), key("audio.pan", 2, 1),
    ]), empty);
    expect([0, 1.9999, 2, 4].map(t => level(points, t))).toEqual([-1, -1, 1, 1]);
  });

  it.each(["ease-in-out", "ease-out", "bezier", "ease-in"] as const)(
    "follows %s at a split, even when the first original key is before the clip", easing => {
      const first = { ...key("volume", -1.25, 0.2, easing),
        bezierHandles: { in: { x: 0.33, y: 0.23 }, out: { x: 0.65, y: 0.95 } } };
      const keys = [first, key("volume", 2.5, 1)];
      const points = lane(keys);
      expect(points[0].time).toBe(0);
      for (const time of [0, 0.127, 0.588, 1.927, 2.5, 3.5]) {
        expect(level(points, time)).toBeCloseTo(keyframeEngine.getValueAtTime(keys, time).value as number, 4);
      }
    });

  it("uses one curve per property and does not bake an override back into stored keyframes", () => {
    const keys = [key("volume", 0, 0.25), key("pan", 0, -0.5)];
    const volume = [{ time: 0, value: 0.8 }];
    const c = clip(keys, { automation: { volume } });
    expect(resolveClipVolumeAutomation(c, empty)).toEqual(volume);
    expect(resolveClipPanAutomation(c, empty)).toEqual([{ time: 0, value: -0.5 }]);
    expect(lane(keys)).toEqual([{ time: 0, value: 0.25 }]);
    expect(c.automation).toEqual({ volume });
    expect(c.keyframes).toHaveLength(2);
  });

  it("uses a linked source only when the clip has no local curve", () => {
    const linked = clip([key("volume", 0, 0.2), key("pan", 0, -1)]);
    const a = clip([key("pan", 0, 0.5)], { id: "b", trackId: "a", metadata: { separatedFromClipId: "a" } });
    const timeline = { tracks: [{ id: "v", clips: [linked] } as Track] };
    expect(resolveClipVolumeAutomation(a, timeline)).toEqual([{ time: 0, value: 0.2 }]);
    expect(resolveClipPanAutomation(a, timeline)).toEqual([{ time: 0, value: 0.5 }]);
  });

  it("bounds expansion of a long easing segment, rejects invalid data and reuses immutable curves", () => {
    const keys = [key("volume", 0, -1, "ease-in"), key("volume", 2, NaN), key("volume", 21600, 8)];
    const result = lane(keys);
    expect(result.length).toBeLessThanOrEqual(4098);
    expect(level(result, 0)).toBe(0);
    expect(level(result, 21600)).toBe(4);
    expect(lane(keys)).toBe(result);
    expect(lane([...keys])).not.toBe(result);
    expect(lane([key("volume", -1, 0.8), key("volume", -0.5, 0.4)])).toEqual([{ time: 0, value: 0.4 }]);
  });
});
