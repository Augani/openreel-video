import { afterEach, describe, expect, it, vi } from "vitest";
import { WebGPURenderer } from "./webgpu-renderer-impl";

class TestOffscreenCanvas {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
}

describe("WebGPURenderer lifecycle", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("retains separate uniforms until submit, reuses them next frame and releases them on destroy", async () => {
    vi.stubGlobal("GPUBufferUsage", { UNIFORM: 1, COPY_DST: 2 });
    vi.stubGlobal("OffscreenCanvas", class extends TestOffscreenCanvas {
      transferToImageBitmap = vi.fn(() => ({}));
    });
    // WebGPU reads a draw's buffer at submission. Keep references instead of
    // snapshotting writes so accidental sharing between layers is observable.
    const allocated: Array<{ opacity: number; destroy: () => void }> = [];
    const draws: typeof allocated = [];
    const submitted: number[][] = [];
    const pass = {
      setPipeline: vi.fn(),
      setBindGroup(index: number, group: { buffer: typeof allocated[number] }) {
        if (index === 0) draws.push(group.buffer);
      },
      draw: vi.fn(),
      end: vi.fn(),
    };
    const device = {
      createBuffer() {
        const buffer = { opacity: 0, destroy: vi.fn() };
        allocated.push(buffer);
        return buffer;
      },
      createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: vi.fn() }),
      createBindGroup: ({ entries }: { entries: Array<{ resource: unknown }> }) => entries[0].resource,
      queue: {
        writeBuffer(buffer: typeof allocated[number], _offset: number, data: ArrayBuffer) {
          buffer.opacity = new Float32Array(data)[16];
        },
        submit() { submitted.push(draws.splice(0).map(buffer => buffer.opacity)); },
      },
      destroy: vi.fn(),
    };
    const texture = { createView: vi.fn(), destroy: vi.fn() } as unknown as GPUTexture;
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement, width: 64, height: 64 });
    Object.assign(renderer, {
      device, context: { getCurrentTexture: () => texture }, frameBuffers: [texture, texture],
      textureSampler: {}, transformPipeline: {}, transformUniformLayout: {}, transformTextureLayout: {},
      borderRadiusPipeline: {}, borderRadiusUniformLayout: {}, borderRadiusTextureLayout: {},
    });

    const transform = {
      position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, anchor: { x: 0.5, y: 0.5 }, rotation: 0, opacity: 1,
    };
    const frames = [[1, 0.75, 0.5, 0.25], [0.5, 1]];
    for (const opacities of frames) {
      renderer.beginFrame();
      opacities.forEach((opacity, i) => renderer.renderLayer({
        texture, transform, effects: [], opacity, borderRadius: i % 2 ? 10 : 0,
      }));
      await renderer.endFrame();
    }
    expect(submitted).toEqual(frames);
    expect(allocated).toHaveLength(4);
    renderer.destroy();
    for (const buffer of allocated) expect(buffer.destroy).toHaveBeenCalledOnce();
  });

  it("does not report or recover from an intentional device teardown", async () => {
    vi.stubGlobal("OffscreenCanvas", TestOffscreenCanvas);
    let resolveLost: ((info: GPUDeviceLostInfo) => void) | undefined;
    const lost = new Promise<GPUDeviceLostInfo>((resolve) => {
      resolveLost = resolve;
    });
    const device = {
      lost,
      destroy: vi.fn(() =>
        resolveLost?.(
          {
            reason: "destroyed",
            message: "Device was destroyed",
          } as unknown as GPUDeviceLostInfo,
        ),
      ),
    } as unknown as GPUDevice;
    const renderer = new WebGPURenderer({
      canvas: {} as HTMLCanvasElement,
      width: 1920,
      height: 1080,
    });
    const internal = renderer as unknown as {
      device: GPUDevice | null;
      setupDeviceLossHandling: () => void;
      attemptDeviceRecreation: () => Promise<void>;
    };
    internal.device = device;
    internal.attemptDeviceRecreation = vi.fn(async () => undefined);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const callback = vi.fn();
    renderer.onDeviceLost(callback);
    internal.setupDeviceLossHandling();

    renderer.destroy();
    await lost;
    await Promise.resolve();

    expect(device.destroy).toHaveBeenCalledOnce();
    expect(warning).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
    expect(internal.attemptDeviceRecreation).not.toHaveBeenCalled();
  });

  it("keeps the owner's loss callbacks across a recreation and coalesces concurrent recreations", async () => {
    vi.stubGlobal("OffscreenCanvas", TestOffscreenCanvas);
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement, width: 64, height: 64 });
    const internal = renderer as unknown as { initialize: () => Promise<boolean> };
    let release!: (ok: boolean) => void;
    internal.initialize = vi.fn(() => new Promise<boolean>((resolve) => (release = resolve)));
    const callback = vi.fn();
    renderer.onDeviceLost(callback);

    // the owner's handler and the renderer's own retry loop both ask: one initialize, shared result
    const first = renderer.recreateDevice();
    const second = renderer.recreateDevice();
    expect(second).toBe(first);
    release(true);
    await expect(first).resolves.toBe(true);
    expect(internal.initialize).toHaveBeenCalledTimes(1);

    // a second loss must still reach the owner
    const callbacks = (renderer as unknown as { deviceLostCallbacks: Array<() => void> }).deviceLostCallbacks;
    expect(callbacks).toEqual([callback]);

    // a failed recreation leaves the renderer lost (not alive) and can be retried
    const failed = renderer.recreateDevice();
    release(false);
    await expect(failed).resolves.toBe(false);
    expect(renderer.isLost()).toBe(true);
    const retry = renderer.recreateDevice();
    release(true);
    await expect(retry).resolves.toBe(true);
    expect(internal.initialize).toHaveBeenCalledTimes(3);
  });
});
