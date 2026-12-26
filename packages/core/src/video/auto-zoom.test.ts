import { describe, expect, it } from "vitest";
import { buildAutoZoomKeys, DEFAULT_AUTO_ZOOM, isAutoZoomKey, zoomTransform, zoomViewport } from "./auto-zoom";
import { keyframeEngine } from "./keyframe-engine";
import { screenActivity, selectZoomPoints } from "./screen-activity";
import type { Keyframe, Transform } from "../types/timeline";

const transform: Transform = {
  scale: { x: 1, y: 1 }, anchor: { x: 0.5, y: 0.5 }, position: { x: 0, y: 0 },
  opacity: 1, rotation: 0, fitMode: "contain",
};
const geometry = { width: 1920, height: 1080, sourceWidth: 1920, sourceHeight: 1080, frameRate: 30 };
const point = { time: 3, x: 0.75, y: 0.3 };
const plan = { ...DEFAULT_AUTO_ZOOM, zoom: 2, points: [point] };
const other: Keyframe = { id: "manual", property: "opacity", value: 0.5, time: 1, easing: "linear" };
const clip = { id: "cam", duration: 8, transform, keyframes: [other] };
const at = (keys: Keyframe[], property: string, time: number) =>
  keyframeEngine.getValueAtTime(keys.filter(k => k.property === property), time).value as number;

describe("automatic zoom camera moves", () => {
  it("centers the interaction then restores the picture and preserves unrelated channels", () => {
    const keys = buildAutoZoomKeys(clip, geometry, plan);
    expect(keys.filter(k => !isAutoZoomKey(k))).toEqual([other]);
    expect(at(keys, "position.x", 3)).toBeCloseTo(-960);
    expect(at(keys, "position.y", 3)).toBeCloseTo(432);
    expect(at(keys, "scale.x", 3)).toBe(2);
    expect(at(keys, "scale.x", 2)).toBeGreaterThan(1);
    expect(at(keys, "scale.x", 2)).toBeLessThan(2);
    for (const t of [0, 1, 5, 7.9]) {
      expect(at(keys, "position.x", t)).toBe(0);
      expect(at(keys, "scale.y", t)).toBe(1);
    }
    expect(buildAutoZoomKeys({ ...clip, keyframes: keys }, geometry, plan)).toEqual(keys);
  });

  it("pans between nearby targets while staying zoomed and pulls out before a gap", () => {
    const keys = buildAutoZoomKeys(clip, geometry, { ...plan, points: [
      { ...point, time: 7 }, point, { ...point, x: 0.25, time: 4 },
    ] });
    expect(at(keys, "position.x", 3.5)).toBeCloseTo(0);
    expect(at(keys, "scale.x", 3.5)).toBe(2);
    expect(at(keys, "scale.x", 5.5)).toBe(1);
    expect(at(keys, "position.x", 4)).toBeCloseTo(960);
    expect(new Set(keys.map(k => k.id)).size).toBe(keys.length);
  });

  it("keeps every key on a displayable frame for very short and fractional-rate clips", () => {
    const fps = 24000 / 1001;
    const keys = buildAutoZoomKeys({ ...clip, duration: 0.17, keyframes: [] }, { ...geometry, frameRate: fps },
      { ...plan, points: [{ ...point, time: 0 }, { ...point, time: 0.16, x: 0.2 }] });
    for (const k of keys) {
      expect(k.time).toBeGreaterThanOrEqual(0);
      expect(k.time).toBeLessThan(0.17);
      expect(k.time * fps).toBeCloseTo(Math.round(k.time * fps));
    }
    expect(new Set(keys.map(k => [k.property, k.time].join("/"))).size).toBe(keys.length);
  });

  it("avoids a momentary wide shot and holds until just before the next interaction", () => {
    const keys = buildAutoZoomKeys(clip, geometry, {
      ...plan, points: [point, { ...point, x: 0.25, time: 5.5 }],
    });
    expect(at(keys, "scale.x", 4.25)).toBe(2);
    expect(at(keys, "position.x", 4.25)).toBe(-960);
    expect(at(keys, "position.x", 5.5)).toBe(960);
    expect(at(keys, "scale.x", 7)).toBe(1);
  });

  it("honors non-uniform scale, placement, crop, rotation, source fit and sequence pixel aspect", () => {
    const moved = { ...transform, scale: { x: 1.2, y: 1.5 }, position: { x: 18, y: 12 } };
    const keys = buildAutoZoomKeys({ ...clip, transform: moved }, geometry, plan);
    expect(at(keys, "scale.y", 3)).toBe(3);
    expect(at(keys, "position.x", 7)).toBe(18);
    expect(at(keys, "scale.x", 1)).toBe(1.2);
    const cropped = { ...transform, crop: { x: 0.25, width: 0.5, y: 0, height: 1 } };
    expect(zoomTransform(cropped, geometry, { ...point, x: 0.625 }, 2).position.x).toBeCloseTo(-480);
    expect(() => zoomTransform(cropped, geometry, { ...point, x: 0.8 }, 2)).toThrow(/crop/);
    const rotated = zoomTransform({ ...transform, rotation: 90 }, geometry, { ...point, y: 0.5 }, 2);
    expect(rotated.position.x).toBeCloseTo(0);
    expect(rotated.position.y).toBeCloseTo(-960);
    const anamorphic = zoomTransform(transform, { ...geometry, pixelAspectRatio: 2 }, point, 2);
    expect(anamorphic.position.x).toBeCloseTo(-480);
    const covered = zoomTransform({ ...transform, fitMode: "cover" }, { ...geometry, width: 540 }, point, 2);
    expect(covered.position.x).toBeCloseTo(-960);
  });

  it("clamps edge targets so no blank pixels enter the picture", () => {
    for (const x of [0, 0.1, 0.4, 0.6, 0.95, 1]) {
      for (const zoom of [1.1, 1.75, 2, 4]) {
        const result = zoomTransform(transform, geometry, { ...point, x, y: 1 - x }, zoom);
        expect(Math.abs(result.position.x)).toBeLessThanOrEqual(960 * (zoom - 1) + 1e-6);
        expect(Math.abs(result.position.y)).toBeLessThanOrEqual(540 * (zoom - 1) + 1e-6);
      }
    }
  });

  it("previews the same output bounds for edge, mirrored and rotated framing", () => {
    const corner = { ...point, x: 1, y: 0 };
    expect(zoomViewport(transform, geometry, corner, 2)).toEqual([
      { x: 0.5, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.5 }, { x: 0.5, y: 0.5 },
    ]);
    expect(zoomViewport({ ...transform, scale: { x: -1, y: 1 } }, geometry, corner, 2)[0])
      .toEqual({ x: 1, y: 0 });
    const [topLeft] = zoomViewport({ ...transform, rotation: 90 },
      { ...geometry, width: 1080, sourceWidth: 1080 }, { ...point, x: 0.5, y: 0.5 }, 2);
    expect(topLeft.x).toBeCloseTo(0.25);
    expect(topLeft.y).toBeCloseTo(0.75);
  });

  it("protects manual motion and rejects invalid and duplicate targets", () => {
    expect(() => buildAutoZoomKeys({ ...clip, keyframes: [{ ...other, property: "scale.y" }] }, geometry, plan)).toThrow(/motion/);
    expect(() => buildAutoZoomKeys({ ...clip, keyframes: [{ ...other, property: "transform.position.x" }] }, geometry, plan)).toThrow(/motion/);
    for (const patch of [{ zoom: NaN }, { duration: -1 }, { points: [] }, { points: [point, { ...point, time: 3.001 }] },
      { points: [{ ...point, x: 1.1 }] }, { points: [{ ...point, time: 8 }] }, { points: Array(65).fill(point) }])
      expect(() => buildAutoZoomKeys(clip, geometry, { ...plan, ...patch })).toThrow();
  });
});

function picture(rectangles: [number, number, number, number][] = []) {
  const width = 240, height = 160, data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, w, h] of rectangles)
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) data[(j * width + i) * 4] = 220;
  return { width, height, data };
}

describe("screen recording activity", () => {
  const empty = picture(), active = picture([[170, 40, 20, 16]]);
  it("locates a button change without guessing a click from a static frame", () => {
    const found = screenActivity(empty, active, active, 1.2);
    expect(found?.time).toBe(1.2);
    expect(found?.x).toBeCloseTo(0.75, 1);
    expect(found?.y).toBeCloseTo(0.3, 1);
    expect(screenActivity(empty, active, active, 1.2, { x: 0, y: 0, width: 0.5, height: 1 })).toBeNull();
    expect(screenActivity(active, active, active, 1.2)).toBeNull();
  });

  it("rejects cuts, transient flashes and scattered changes", () => {
    const cut = picture([[0, 0, 240, 160]]);
    const scroll = picture([[10, 10, 12, 12], [100, 70, 12, 12], [210, 90, 12, 12]]);
    expect(screenActivity(empty, cut, cut, 1)).toBeNull();
    expect(screenActivity(empty, active, empty, 1)).toBeNull();
    expect(screenActivity(empty, scroll, scroll, 1)).toBeNull();
  });

  it("picks the landing point when a small cursor moves and then stops", () => {
    const start = picture([[35, 49, 6, 9]]);
    const moving = picture([[125, 69, 6, 9]]);
    const stop = picture([[204, 92, 6, 9]]);
    const hit = screenActivity(moving, stop, stop, 2, undefined, start);
    expect(hit?.arrival).toBe(true);
    expect(hit?.x).toBeCloseTo(207 / 240, 2);
    expect(hit?.y).toBeCloseTo(96.5 / 160, 2);
  });

  it("ignores a recurring status indicator but accepts a real stop on it", () => {
    const indicator = { x: 0.5, y: 0.04, weight: 15 };
    const clicks = [{ x: 0.1, y: 0.7, time: 1 }, { x: 0.9, y: 0.3, time: 3 }];
    const events = [
      ...clicks.map(p => ({ ...p, arrival: true, weight: 35 })),
      ...[1.1, 1.2, 3.25, 5].map(time => ({ ...indicator, time })),
    ];
    expect(selectZoomPoints(events)).toEqual(clicks);
    expect(selectZoomPoints([...events, { ...indicator, arrival: true, time: 8 }]))
      .toEqual([...clicks, { x: 0.5, y: 0.04, time: 8 }]);
    expect(selectZoomPoints(events.filter(e => e.time !== 3.25))).toHaveLength(3);
  });

  it("groups repeated changes, keeps the strongest point and returns time order", () => {
    expect(selectZoomPoints([{ ...point, weight: 3 }, { ...point, time: 2, weight: 1 },
      { ...point, time: 3.5, x: 0.1, weight: 2 }, { ...point, time: 4.4, x: 0.1, weight: 5 },
      { ...point, time: 9, weight: 1 }])).toEqual([point, { ...point, time: 4.4, x: 0.1 }, { ...point, time: 9 }]);
    expect(selectZoomPoints([1, 2.6, 5, 9].map(time => ({ ...point, time, weight: 2 }))))
      .toEqual([{ ...point, time: 1 }]);
  });
});
