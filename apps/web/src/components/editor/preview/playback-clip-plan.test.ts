import { describe, expect, it } from "vitest";
import { indexNativeVideos, planPlaybackStills } from "./playback-clip-plan";

const entry = (index: number, start: number, duration = 1, track = 0) => ({
  trackIndex: track,
  clipIndex: index,
  clip: { id: "c" + index, startTime: start, duration },
});

describe("native video lookup", () => {
  it("uses half-open cuts and finds the next clip across a gap", () => {
    const clips = [entry(0, 0), entry(1, 1), entry(2, 3)];
    const plan = indexNativeVideos(clips);
    expect(plan.at(-1)).toBeNull();
    expect(plan.at(0)).toBe(clips[0]);
    expect(plan.at(1)).toBe(clips[1]);
    expect(plan.at(2)).toBeNull();
    expect(plan.at(3)).toBe(clips[2]);
    expect(plan.at(4)).toBeNull();
    expect(plan.next("c1")).toBe(clips[2]);
    expect(plan.byId("c0")).toBe(clips[0]);
    expect(plan.byId("absent")).toBeNull();
    expect(plan.next("absent")).toBeNull();
    expect(plan.next("c2")).toBeNull();
    expect(indexNativeVideos([]).at(0)).toBeNull();
  });

  it("matches a linear scan after jumps in a 4,000-cut edit", () => {
    const clips = Array.from({ length: 4000 }, (_, i) => entry(i, i * 0.75, i % 3 ? 0.75 : 0.5));
    const plan = indexNativeVideos(clips);
    for (let i = 0; i < 240; i++) {
      const time = (i * 113 % 4000) * 0.75 + (i % 4) * 0.25;
      const active = clips.find(({ clip }) => clip.startTime <= time && time < clip.startTime + clip.duration);
      expect(plan.at(time)).toBe(active ?? null);
    }
  });
});

describe("image tracks during playback", () => {
  it("walks boundaries in track order and resets after a backwards jump", () => {
    const top = entry(1, 2, 2, 0);
    const back = entry(2, 0, 3, 2);
    const middle = entry(3, 1, 2, 1);
    const last = entry(4, 9, 5, 0);
    const at = planPlaybackStills([top, back, last, middle]);
    expect(at(0)).toEqual({ visible: [back], next: [middle] });
    expect(at(0.75)).toBe(at(0));
    expect(at(2)).toEqual({ visible: [back, middle, top], next: [last] });
    expect(at(3)).toEqual({ visible: [top], next: [last] });
    expect(at(4)).toEqual({ visible: [], next: [last] });
    expect(at(10)).toEqual({ visible: [last], next: [] });
    expect(at(1)).toEqual({ visible: [back, middle], next: [top] });
    expect(at(0.5).visible).toEqual([back]);
    expect(at(20).visible).toEqual([]);
  });

  it("preserves same-track order and skips stills ending at the start position", () => {
    const entries = [entry(0, 1), entry(1, 1), entry(2, 0)];
    const at = planPlaybackStills(entries);
    expect(at(0).next).toEqual(entries.slice(0, 2));
    expect(at(1).visible).toEqual(entries.slice(0, 2));
    expect(planPlaybackStills([])(2)).toEqual({ visible: [], next: [] });
  });
});
