import { afterEach, describe, expect, it, vi } from "vitest";
import { rulerMap, seekPoint } from "../scripts/lib/perf-probes.mjs";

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

  it("scrolls the same seek targets past a clipped edge and back on a 1024px window", async () => {
    const viewport = { left: 169, right: 980 };
    const tracks = { scrollLeft: 0, getBoundingClientRect: () => viewport };
    let rendered = 0;
    const ruler = {
      getBoundingClientRect: () => ({ left: viewport.left - rendered, top: 510, height: 26 }),
      contains: (element: unknown) => element === ruler,
    };
    vi.stubGlobal("document", {
      querySelector: (selector: string) => selector.includes("scroll") ? tracks : ruler,
      elementFromPoint: (x: number) => x >= viewport.left && x < viewport.right ? ruler : null,
    });
    vi.stubGlobal("window", { __perfMon: { hash: () => "prior frame" } });
    vi.stubGlobal("requestAnimationFrame", (paint: () => void) => {
      rendered = tracks.scrollLeft = Math.max(0, tracks.scrollLeft);
      paint();
    });
    const page = { evaluate: (read: (args: unknown) => unknown, args: unknown) => read(args) };
    const near = await seekPoint(page, 2, 30);
    expect(near).toEqual({ x: 229, y: 523, selected: 2, before: "prior frame" });
    const far = await seekPoint(page, 28.02, 30);
    expect(far.previous).toBe(0);
    expect(far.x).toBeLessThan(viewport.right);
    expect(far.x).toBeGreaterThanOrEqual(viewport.left);
    expect(far.selected).toBeCloseTo(841 / 30);
    const back = await seekPoint(page, 2, 30);
    expect(back.previous).toBeGreaterThan(0);
    expect(back.selected).toBe(near.selected);
  });

  it("fails the probe when the ruler is covered instead of timing an unrelated click", async () => {
    const ruler = {
      getBoundingClientRect: () => ({ left: 169, right: 980, top: 510, height: 26 }),
      contains: () => false,
    };
    vi.stubGlobal("document", { querySelector: () => ruler, elementFromPoint: () => ({}) });
    const page = { evaluate: (read: (args: unknown) => unknown, args: unknown) => read(args) };
    await expect(seekPoint(page, 5, 30)).rejects.toThrow("not clickable at 5.000s");
  });
});
