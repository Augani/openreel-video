import { describe, expect, it } from "vitest";
import { canHoldLayerFrame } from "./layer-frame";

describe("a retained picture while waiting for decoders", () => {
  const ids = new Set(["main", "inset"]);
  const picture = { time: 4, clipIds: ids };

  it("reuses the same layers for a short gap, measured from the last successfully painted frame", () => {
    expect(canHoldLayerFrame(picture, 4.04, new Set(["main", "inset"]))).toBe(true);
    expect(canHoldLayerFrame(picture, 4.2, ids)).toBe(true);
    expect(canHoldLayerFrame(picture, 4.3, ids)).toBe(false);
  });

  it("rejects the first missed frame, backward jumps and invalid timestamps", () => {
    expect(canHoldLayerFrame(null, 4.04, ids)).toBe(false);
    expect(canHoldLayerFrame(picture, 3.99, ids)).toBe(false);
    expect(canHoldLayerFrame(picture, NaN, ids)).toBe(false);
  });

  it("drops old pixels on a cut, a layer change or an audio-only tail", () => {
    expect(canHoldLayerFrame(picture, 4.04, new Set(["new", "inset"]))).toBe(false);
    expect(canHoldLayerFrame(picture, 4.04, new Set(["main"]))).toBe(false);
    expect(canHoldLayerFrame(picture, 4.04, new Set(["main", "inset", "extra"]))).toBe(false);
    expect(canHoldLayerFrame(picture, 4.04, new Set())).toBe(false);
  });
});
