import { afterEach, describe, expect, it, vi } from "vitest";
import { rulerMap } from "../scripts/lib/perf-probes.mjs";

describe("timeline seek benchmark", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([6, 12])("maps clicks to the ruler edge with labels inset by %i px", async (inset) => {
    const left = 210;
    const ruler = {
      getBoundingClientRect: () => ({ left, width: 900, right: left + 900, top: 100, height: 26 }),
      // The first visible label may come after the origin on a scrolled timeline.
      querySelectorAll: () => [5, 10, 15].map(seconds => ({
        textContent: `00:00:${String(seconds).padStart(2, "0")}:00`,
        getBoundingClientRect: () => ({ left: left + seconds * 30 + inset }),
      })),
    };
    vi.stubGlobal("document", { querySelector: () => ruler });
    const map = await rulerMap({ evaluate: (read: () => unknown) => read() });
    expect(map.pxPerSec).toBe(30);
    expect(map.x0 + 4 * map.pxPerSec).toBe(left + 120);
    expect(map.maxT).toBeCloseTo(860 / 30);
  });
});
