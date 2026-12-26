import { expect, it } from "vitest";
import { sampleClipAutomation } from "./clip-automation-sample";

it("samples the base, interpolated and held values at exact clip times", () => {
  const points = [{ time: 2, value: -1 }, { time: 4, value: 1 }];
  expect(sampleClipAutomation([], 2, 0.5)).toEqual({ value: 0.5, nextIndex: 0 });
  expect(sampleClipAutomation(points, 1, 0.5)).toEqual({ value: -0.25, nextIndex: 0 });
  expect(sampleClipAutomation(points, 2, 0)).toEqual({ value: -1, nextIndex: 0 });
  expect(sampleClipAutomation(points, 3, 0)).toEqual({ value: 0, nextIndex: 1 });
  expect(sampleClipAutomation(points, 5, 0)).toEqual({ value: 1, nextIndex: 2 });
});

it("looks up a key in a large clip without walking the preceding keys on each frame", () => {
  let reads = 0;
  const points = Array.from({ length: 100_000 }, (_, i) => ({
    get time() { reads++; return i; }, value: i % 2,
  }));
  expect(sampleClipAutomation(points, 99801.25, 0)).toEqual({ value: 0.75, nextIndex: 99802 });
  expect(reads).toBeLessThan(24);
});
