import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../types";
import type { VideoEngine } from "../video/video-engine";
import type { AudioEngine } from "../audio/audio-engine";
import { PlaybackController } from "./playback-controller";

vi.mock("../audio/realtime-audio-graph", () => ({
  initializeRealtimeAudioGraph: () => ({
    stopScheduler: vi.fn(),
    seekTo: vi.fn(),
    dispose: vi.fn(),
  }),
}));

let controller: PlaybackController;

afterEach(() => {
  controller?.resetDroppedFrames();
  controller?.dispose();
  vi.unstubAllGlobals();
});

// Use the real master clock and its subscription. The display tick and audio
// time are independent, so tests can advance the clock during a slow decode.
async function start(frameRate?: number, projectRate = 30) {
  let now = 0;
  let update: FrameRequestCallback;
  vi.stubGlobal("AudioContext", class {
    readonly state = "running";
    get currentTime() { return now; }
    close() { return Promise.resolve(); }
  });
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    update = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());

  const frame = (timestamp: number) => ({ image: { close: vi.fn() }, timestamp, width: 4, height: 4 });
  const renderFrame = vi.fn(async (_project: Project, time: number) => frame(time));
  controller = new PlaybackController({ frameRate, enableAudio: false });
  await controller.initialize({ renderFrame } as unknown as VideoEngine, {} as AudioEngine);
  controller.setProject({
    settings: { frameRate: projectRate },
    timeline: { duration: 100, tracks: [] },
    mediaLibrary: { items: [] },
  } as unknown as Project);
  const presented: number[] = [];
  controller.addEventListener("framerendered", e => presented.push(e.time));
  await controller.play();
  const tick = async (seconds: number) => {
    now = seconds;
    update(seconds * 1000);
    await setImmediate();
  };
  return { clock: controller.getMasterClock(), renderFrame, frame, tick, presented };
}

describe("controller playback cadence", () => {
  it("recovers on the next available tick after a late frame and counts only missed video frames", async () => {
    const { tick, renderFrame, frame, presented } = await start();
    let finish!: () => void;
    renderFrame.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(frame(0)); }));
    await tick(0);
    await tick(0.05);
    await tick(0.1);
    expect(renderFrame).toHaveBeenCalledOnce();
    finish();
    await setImmediate();
    await tick(0.12);
    await tick(0.15);
    expect(presented).toEqual([0, 0.12, 0.15]);
    expect(controller.getDroppedFrames()).toBe(2);
  });

  it.each([60, 75, 120])("renders each movie frame once on a %i Hz display", async refresh => {
    const { tick, presented } = await start(undefined, 24);
    for (let i = 0; i < refresh; i++) await tick(i / refresh);
    expect(presented.map(t => Math.floor(t * 24))).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(controller.getDroppedFrames()).toBe(0);
  });

  it("respects a configured preview rate and keeps emitting time on repeated display ticks", async () => {
    const { tick, presented } = await start(24, 60);
    const updates: number[] = [];
    controller.addEventListener("timeupdate", e => updates.push(e.time));
    for (const t of [0, 0.017, 0.034, 0.051]) await tick(t);
    expect(presented).toEqual([0, 0.051]);
    expect(updates).toEqual([0, 0.017, 0.034, 0.051]);
    expect(controller.getDroppedFrames()).toBe(0);
  });

  it("keeps fractional frame boundaries stable over long timelines", async () => {
    const fps = 30000 / 1001;
    const { clock } = await start(undefined, fps);
    for (const frame of [1, 7, 365, 2_589_408, 9_000_000]) {
      const boundary = frame / fps;
      expect(clock.frameAt(boundary - 0.000001)).toBe(frame - 1);
      expect(clock.frameAt(boundary)).toBe(frame);
    }
  });

  it("starts a fresh interval for a direct clock seek, a loop wrap and a restart", async () => {
    const { clock, tick, presented } = await start();
    await tick(0);
    clock.seek(50);
    await setImmediate();
    await tick(0.01);
    clock.setLoop(true, 49, 50.05);
    await tick(0.06);
    await tick(0.1);
    expect(controller.getDroppedFrames()).toBe(0);
    controller.pause();
    await controller.play();
    await tick(0.101);
    expect(presented.map(t => Math.round(t * 1000))).toEqual([0, 50000, 49010, 49050, 49051]);
    expect(controller.getDroppedFrames()).toBe(0);
  });

  it("closes a pending frame from before a seek and draws the new position on the next tick", async () => {
    const { clock, tick, presented, frame, renderFrame } = await start();
    const old = frame(0);
    let finish!: () => void;
    renderFrame.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(old); }));
    await tick(0);
    clock.seek(6);
    finish();
    await setImmediate();
    await tick(0.02);
    expect(old.image.close).toHaveBeenCalledOnce();
    expect(presented).toEqual([6.02]);
    expect(controller.getDroppedFrames()).toBe(0);
  });

  it("does not schedule both a playing frame and a paused still for the same seek", async () => {
    const { tick, presented } = await start();
    await tick(0);
    await controller.seek(5);
    await setImmediate();
    await tick(0.01);
    expect(presented).toEqual([0, 5]);
    expect(controller.getDroppedFrames()).toBe(0);
  });

  it("counts a failed frame once, without retrying it on every monitor refresh", async () => {
    const { tick, renderFrame, presented } = await start();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderFrame.mockRejectedValueOnce(new Error("decoder unavailable"));
      for (const t of [0, 0.01, 0.02, 0.034]) await tick(t);
      expect(presented).toEqual([0.034]);
      expect(renderFrame).toHaveBeenCalledTimes(2);
      expect(controller.getDroppedFrames()).toBe(1);
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });
});
