import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getExportEngine, getVideoEngine, IDLE_RENDER_DELAY_MS, IdleRenderScheduler } from "@openreel/core";
import { useEngineStore } from "../../stores/engine-store";
import { useProjectStore } from "../../stores/project-store";
import { renderCacheService } from "../render-cache-service";
import { isExportQueueRunning, setExportQueueRunning } from "../export-queue/export-queue-activity";
import { runExportJob } from "../export-queue/export-queue-runner";
import { createExportJobRunner } from "./export-job-runner";

vi.mock("../export-queue/export-queue-runner", () => ({ runExportJob: vi.fn() }));

const run = createExportJobRunner();
const options = { extended: true, format: "mp4", codec: "h264", bitrateKbps: 12000 };
const done = {
  output: { filename: "result.mp4", path: "/tmp/result.mp4", bytes: 10, storage: "disk" as const },
  framesFromCache: 0,
  cacheFramesAvailable: false,
};

describe("preview rendering during exports", () => {
  beforeEach(async () => {
    vi.stubGlobal("indexedDB", undefined);
    useProjectStore.getState().createNewProject("Export priority");
    const { project } = useProjectStore.getState();
    useProjectStore.setState({ project: { ...project, timeline: { ...project.timeline, duration: 1 } } });
    renderCacheService.ensureStarted();
    await renderCacheService.whenReady();
    vi.stubGlobal("openreel", { platform: "desktop" });
  });

  afterEach(() => {
    setExportQueueRunning(false);
    renderCacheService.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("interrupts background rendering for a direct agent job and blocks manual renders until delivery", async () => {
    const notify = vi.spyOn(IdleRenderScheduler.prototype, "notifyActivity");
    vi.spyOn(renderCacheService, "getRenderRange").mockReturnValue({ start: 0, end: 1 });
    const render = vi.spyOn(renderCacheService.instance, "renderRanges").mockResolvedValue({
      status: "completed", framesRendered: 30, framesSkipped: 0, totalFrames: 30, elapsedMs: 50, bytes: 100, codec: "test",
    });
    let finish!: () => void;
    vi.mocked(runExportJob).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(done); }));
    const pending = run("exportVideo", options);
    try {
      expect(runExportJob).toHaveBeenCalledOnce();
      expect(isExportQueueRunning()).toBe(false);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(await renderCacheService.renderInToOut()).toBeNull();
      expect(render).not.toHaveBeenCalled();
    } finally {
      finish?.();
    }
    expect(await pending).toMatchObject({ ok: true });
    expect(notify).toHaveBeenCalledTimes(2);
    expect(await renderCacheService.renderInToOut()).toMatchObject({ status: "completed" });
  });

  it("resumes previews after failed exports, including the default engine path", async () => {
    const notify = vi.spyOn(IdleRenderScheduler.prototype, "notifyActivity");
    vi.mocked(runExportJob).mockRejectedValueOnce(new Error("encoder failed"));
    expect(await run("exportVideo", options)).toMatchObject({ ok: false, error: "encoder failed" });
    expect(notify).toHaveBeenCalledTimes(2);
    vi.spyOn(getExportEngine(), "exportVideo").mockImplementationOnce(() => { throw new Error("init failed"); });
    expect(await run("exportVideo", {})).toMatchObject({ ok: false, error: "init failed" });
    expect(notify).toHaveBeenCalledTimes(4);
  });

  it("waits a full quiet period after the queue stops, even when it outlasts the idle delay", async () => {
    vi.useFakeTimers();
    const initial = useEngineStore.getState().videoEngine;
    try {
      useEngineStore.setState({ videoEngine: getVideoEngine() });
      const prepare = vi.spyOn(renderCacheService.instance, "setProject");
      setExportQueueRunning(true);
      await vi.advanceTimersByTimeAsync(IDLE_RENDER_DELAY_MS * 2 + 1);
      expect(prepare).not.toHaveBeenCalled();
      setExportQueueRunning(false);
      await vi.advanceTimersByTimeAsync(IDLE_RENDER_DELAY_MS - 1);
      expect(prepare).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(prepare).toHaveBeenCalledOnce();
    } finally {
      useEngineStore.setState({ videoEngine: initial });
      vi.useRealTimers();
    }
  });

  it("does not take over the queue's encoder or its cancellation handle", async () => {
    setExportQueueRunning(true);
    vi.mocked(runExportJob).mockClear().mockResolvedValue(done);
    expect(await run("exportVideo", options)).toMatchObject({ ok: false, code: "EDITOR_BUSY" });
    expect(runExportJob).not.toHaveBeenCalled();
    expect(isExportQueueRunning()).toBe(true);
    setExportQueueRunning(false);
    expect(await run("exportVideo", options)).toMatchObject({ ok: true });
  });

  it("keeps the idle renderer paused until the last owner releases it", async () => {
    const notify = vi.spyOn(IdleRenderScheduler.prototype, "notifyActivity");
    let cancel!: () => void;
    vi.mocked(runExportJob).mockImplementationOnce(() => new Promise((_, reject) => {
      cancel = () => reject(new DOMException("Cancelled", "AbortError"));
    }));
    const pending = run("exportVideo", options);
    setExportQueueRunning(true);
    setExportQueueRunning(true);
    cancel();
    expect(await pending).toMatchObject({ ok: false, error: expect.stringContaining("Cancelled") });
    expect(isExportQueueRunning()).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    setExportQueueRunning(false);
    expect(notify).toHaveBeenCalledTimes(2);
    renderCacheService.dispose();
    setExportQueueRunning(true);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
