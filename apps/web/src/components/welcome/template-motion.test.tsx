import { BUILTIN_TEMPLATES, GraphicsEngine, TemplateEngine, TitleEngine } from "@openreel/core";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toScriptableTemplate } from "../../services/template-catalog";
import { TemplateHero } from "./TemplateHero";
import * as thumbnails from "./template-thumbnail";

const { renderTemplateMotionFrames, TEMPLATE_MOTION_FRAMES } = thumbnails;
const quote = BUILTIN_TEMPLATES.find((t) => t.id === "builtin-quote-card")!;
const content = new TemplateEngine().applyTemplate(quote, {}).project;

async function preview(template = quote) {
  const frames: OffscreenCanvas[] = [];
  await renderTemplateMotionFrames(template, (frame, index) => {
    expect(index).toBe(frames.length);
    frames.push(frame);
  });
  expect(frames).toHaveLength(TEMPLATE_MOTION_FRAMES);
  return frames;
}

describe("template motion previews", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1280, height: 720 })));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the quote intro and the fully visible titles once each, local to this preview", async () => {
    const paint = vi.spyOn(TitleEngine.prototype, "renderText");
    const frames = await preview();
    expect(new Set(frames).size).toBe(2);
    expect(frames[0]).not.toBe(frames[1]);
    expect(frames.slice(1).every((frame) => frame === frames[1])).toBe(true);
    expect(paint).toHaveBeenCalledTimes(2 * content.textClips!.length);
    expect((await preview())[1]).not.toBe(frames[1]);
  });

  it("keeps a shorter layer's intro and outro separate from the hold", async () => {
    const [a, b] = content.textClips!;
    const textClips = [a, { ...b, duration: 2 }];
    const frames = await preview({ ...quote, projectContent: { ...content, textClips } });
    expect(frames[1]).not.toBe(frames[2]);
    expect(frames[5]).toBe(frames[8]);
    expect(frames[12]).not.toBe(frames[13]);
  });

  it.each(["scroll", "shader", "keyframe", "outro", "shape", "custom font"] as const)("renders each frame with a %s layer", async (kind) => {
    const [a, b] = content.textClips!;
    const textClips = [a, {
      ...b,
      ...(kind === "scroll" && { scroll: { mode: "roll" as const, startOffscreen: true, endOffscreen: true } }),
      ...(kind === "shader" && { style: { ...b.style, shader: { shaderId: "test", params: {} } } }),
      ...(kind === "custom font" && { style: { ...b.style, fontFamily: "Custom" } }),
      ...(kind === "keyframe" && { keyframes: [{ id: "k", property: "opacity", time: 1, value: 0, easing: "linear" as const }] }),
      ...(kind === "outro" && { animation: { ...b.animation!, out: { preset: "wave" as const, params: {} } } }),
    }];
    const shapeClips = kind === "shape" ? [new GraphicsEngine().createRectangle("t", 0, 5, 100, 50)] : [];
    const frames = await preview({ ...quote, projectContent: { ...content, textClips, shapeClips } });
    expect(new Set(frames).size).toBe(TEMPLATE_MOTION_FRAMES);
  });

  it("stops delivery if the pointer leaves during a shared hold", async () => {
    const abort = new AbortController();
    const delivered: number[] = [];
    await renderTemplateMotionFrames(quote, (_, i) => {
      delivered.push(i);
      if (i === 3) abort.abort();
    }, abort.signal);
    expect(delivered).toEqual([0, 1, 2, 3]);
  });

  it("waits for the first frame, then starts at zero even after a slow load", async () => {
    let deliver: Parameters<typeof renderTemplateMotionFrames>[1] | undefined;
    vi.spyOn(thumbnails, "renderTemplateMotionFrames").mockImplementation(async (_, emit) => { deliver = emit; });
    const raf = vi.fn((_callback: (timestamp: number) => void) => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    const { container } = render(<TemplateHero template={toScriptableTemplate(quote)} />);
    const hero = container.querySelector("[data-template-hero]")!;
    const canvas = hero.querySelector("canvas")!;
    fireEvent.focus(hero);
    await waitFor(() => expect(deliver).toBeDefined());
    expect(raf).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) deliver!(new OffscreenCanvas(640, 360), i);
    expect(raf).toHaveBeenCalledOnce();
    act(() => raf.mock.calls[0][0](2_000));
    expect(canvas.dataset.heroFrame).toBe("0");
    act(() => raf.mock.calls[1][0](2_101));
    expect(canvas.dataset.heroFrame).toBe("1");
    fireEvent.blur(hero);
    expect(canvas.dataset.heroFrame).toBeUndefined();
    expect(hero.getAttribute("data-hero-state")).toBe("still");
  });
});
