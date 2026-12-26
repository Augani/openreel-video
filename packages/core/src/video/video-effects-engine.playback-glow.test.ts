import { afterEach, describe, expect, it, vi } from "vitest";
import type { Effect } from "../types/timeline";
import { VideoEffectsEngine } from "./video-effects-engine";

const glow: Effect = { id: "g", enabled: true, type: "glow", params: { radius: 18, color: "#ffd9a0" } };
const input = { width: 1920, height: 1080 } as ImageBitmap;
const opaque = { opaquePlayback: true };

function makeEngine(useGPU = true) {
  const contexts: Array<ReturnType<typeof context>> = [];
  const context = (canvas: Surface) => ({
    canvas, filter: "none", globalCompositeOperation: "source-over",
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(),
    drawImage: vi.fn(), fillRect: vi.fn(), isContextLost: vi.fn(() => false),
  });
  class Surface {
    constructor(readonly width: number, readonly height: number) {}
    getContext() {
      const ctx = context(this);
      contexts.push(ctx);
      return ctx;
    }
    transferToImageBitmap = vi.fn(() => ({ width: this.width, height: this.height, close: vi.fn() }));
  }
  vi.stubGlobal("OffscreenCanvas", Surface);
  const engine = new VideoEffectsEngine({ width: 1920, height: 1080, useGPU });
  const normal = { ...input, close: vi.fn() } as unknown as ImageBitmap;
  const fallback = vi.spyOn(engine as unknown as {
    applyEffectsCPU(image: ImageBitmap, effects: Effect[]): Promise<ImageBitmap>;
  }, "applyEffectsCPU").mockResolvedValue(normal);
  return { engine, normal, fallback, contexts };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("opaque playback glow", () => {
  it("reuses two surfaces, hands off independent frames and responds to preview quality changes", async () => {
    const { engine, fallback, contexts } = makeEngine();
    const a = await engine.applyEffects(input, [glow], opaque);
    const b = await engine.applyEffects(input, [glow], opaque);
    expect(a.image).not.toBe(b.image);
    expect(contexts).toHaveLength(2);
    expect(contexts[0].canvas.transferToImageBitmap).toHaveBeenCalledTimes(2);
    expect(contexts[1].fillRect).toHaveBeenCalledTimes(2);
    expect(a.image.close).not.toHaveBeenCalled();
    const smaller = { width: 960, height: 540 } as ImageBitmap;
    const half = await engine.applyEffects(smaller, [glow], opaque);
    expect(half.image).toMatchObject({ width: 960, height: 540 });
    expect(contexts).toHaveLength(4);
    engine.dispose();
    await engine.applyEffects(smaller, [glow], opaque);
    expect(contexts).toHaveLength(6);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("keeps export, transparent inputs, multi-effect stacks and forced CPU on their existing path", async () => {
    const { engine, normal, contexts } = makeEngine();
    expect((await engine.applyEffects(input, [glow])).image).toBe(normal);
    expect((await engine.applyEffects(input, [glow], { opaquePlayback: false })).image).toBe(normal);
    expect((await engine.applyEffects(input, [glow, { ...glow, id: "g2" }], opaque)).image).toBe(normal);
    expect((await engine.applyEffects(input, [{ ...glow, type: "blur" }], opaque)).image).toBe(normal);
    expect(contexts).toHaveLength(0);
    const cpu = makeEngine(false);
    expect((await cpu.engine.applyEffects(input, [glow], opaque)).image).toBe(cpu.normal);
    expect(cpu.contexts).toHaveLength(0);
  });

  it("keeps opaque export glow and Gaussian blur on surfaces in authored order", async () => {
    const { engine, fallback, contexts } = makeEngine();
    const shader = vi.spyOn(engine as unknown as {
      applyProEffectGpu(ctx: unknown, type: string, params: unknown, width: number, height: number): boolean;
    }, "applyProEffectGpu").mockReturnValue(true);
    const blur = { ...glow, id: "blur", type: "gaussian-blur", params: { blurX: 4, blurY: 2 } };
    const result = await engine.applyEffects(input, [glow, blur], { opaqueExport: true });
    expect(fallback).not.toHaveBeenCalled();
    expect(contexts).toHaveLength(2);
    expect(shader).toHaveBeenCalledWith(contexts[0], "gaussian-blur", blur.params, input.width, input.height);
    expect(contexts[1].drawImage.mock.invocationCallOrder[0]).toBeLessThan(shader.mock.invocationCallOrder[0]);
    expect(result.image).not.toBe(input);
    expect(contexts[0].canvas.transferToImageBitmap).toHaveBeenCalledOnce();
    expect(shader.mock.invocationCallOrder[0]).toBeLessThan(contexts[0].canvas.transferToImageBitmap.mock.invocationCallOrder[0]);
    shader.mockReturnValue(false);
    await engine.applyEffects(input, [glow, blur], { opaqueExport: true });
    expect(fallback).toHaveBeenCalledWith(input, [glow, blur]);
    expect(contexts[0].canvas.transferToImageBitmap).toHaveBeenCalledOnce();
  });

  it("keeps transparent frames, unrecognized stacks and forced software exports on the reference path", async () => {
    const { engine, normal, contexts } = makeEngine();
    const blur = { ...glow, id: "blur", type: "gaussian-blur", params: { blurX: 4, blurY: 2 } };
    expect((await engine.applyEffects(input, [glow], { opaqueExport: false })).image).toBe(normal);
    expect((await engine.applyEffects(input, [glow, { ...glow, type: "mask" }], { opaqueExport: true })).image).toBe(normal);
    expect((await engine.applyEffects(input, [blur, glow], { opaqueExport: true })).image).toBe(normal);
    expect((await engine.applyEffects(input, [glow, blur], opaque)).image).toBe(normal);
    expect(contexts).toHaveLength(0);
    const cpu = makeEngine(false);
    expect((await cpu.engine.applyEffects(input, [glow], { opaqueExport: true })).image).toBe(cpu.normal);
    expect(cpu.contexts).toHaveLength(0);
  });

  it("does not draw glow twice when the Gaussian shader is already unavailable", async () => {
    const { engine, contexts, normal } = makeEngine();
    const blur = { ...glow, type: "gaussian-blur", params: { blurX: 10, blurY: 10 } };
    (engine as unknown as { _proGpuFailed: Set<string> })._proGpuFailed.add("gaussian-blur");
    const result = await engine.applyEffects(input, [glow, blur], { opaqueExport: true });
    expect(result.image).toBe(normal);
    expect(contexts).toHaveLength(0);
  });

  it("skips a neutral blur and retries the whole frame if a draw loses its context", async () => {
    const { engine, contexts, normal } = makeEngine();
    const shader = vi.spyOn(engine as unknown as { applyProEffectGpu(): boolean }, "applyProEffectGpu");
    const blur = { ...glow, type: "gaussian-blur", params: { blurX: 0, blurY: 0 } };
    const frame = await engine.applyEffects(input, [glow, blur], { opaqueExport: true });
    expect(frame.image).not.toBe(normal);
    expect(shader).not.toHaveBeenCalled();
    contexts[0].isContextLost.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const retry = await engine.applyEffects(input, [glow], { opaqueExport: true });
    expect(retry.image).toBe(normal);
    expect(contexts[0].canvas.transferToImageBitmap).toHaveBeenCalledOnce();
    expect((await engine.applyEffects(input, [glow], { opaqueExport: true })).image).not.toBe(normal);
    expect(contexts).toHaveLength(4);
  });

  it("recovers from lost contexts and failed transfers on the same frame", async () => {
    const { engine, contexts, normal } = makeEngine();
    await engine.applyEffects(input, [glow], opaque);
    contexts[1].isContextLost.mockReturnValue(true);
    expect((await engine.applyEffects(input, [glow], opaque)).image).toBe(normal);
    expect((await engine.applyEffects(input, [glow], opaque)).image).not.toBe(normal);
    contexts[2].canvas.transferToImageBitmap.mockImplementationOnce(() => { throw new Error("lost"); });
    expect((await engine.applyEffects(input, [glow], opaque)).image).toBe(normal);
    expect((await engine.applyEffects(input, [glow], opaque)).image).not.toBe(normal);
    expect(contexts).toHaveLength(6);
  });
});
