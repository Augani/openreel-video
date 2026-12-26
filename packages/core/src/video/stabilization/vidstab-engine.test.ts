import { afterEach, describe, expect, it, vi } from "vitest";
import { getVidstabEngine } from "./vidstab-engine";

const ffmpeg = vi.hoisted(() => ({ load: vi.fn(), terminate: vi.fn() }));
vi.mock("@ffmpeg/ffmpeg", () => ({
  FFmpeg: class {
    load = ffmpeg.load;
    terminate = ffmpeg.terminate;
  },
}));

afterEach(() => {
  getVidstabEngine().dispose();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("legacy vidstab loader", () => {
  it.each([true, false])("loads the optional core from the editor origin (isolated %s)", async (isolated) => {
    vi.stubGlobal("location", new URL("https://editor.example.test/#/editor"));
    vi.stubGlobal("crossOriginIsolated", isolated);
    const engine = getVidstabEngine();
    await Promise.all([engine.load(), engine.load()]);
    const directory = "https://editor.example.test/ffmpeg-vidstab/" + (isolated ? "mt" : "st");
    expect(ffmpeg.load).toHaveBeenCalledOnce();
    expect(ffmpeg.load).toHaveBeenCalledWith({
      coreURL: directory + "/ffmpeg-core.js",
      wasmURL: directory + "/ffmpeg-core.wasm",
      ...(isolated ? { workerURL: directory + "/ffmpeg-core.worker.js" } : {}),
    });
    expect(engine.isLoaded()).toBe(true);
  });

  it("releases a failed worker and allows a retry", async () => {
    vi.stubGlobal("location", new URL("app://openreel/index.html"));
    const engine = getVidstabEngine();
    ffmpeg.load.mockRejectedValueOnce(new Error("Missing local core"));
    await expect(engine.load()).rejects.toThrow("Missing local core");
    expect(ffmpeg.terminate).toHaveBeenCalledOnce();
    expect(engine.isLoaded()).toBe(false);
    await engine.load();
    expect(ffmpeg.load).toHaveBeenCalledTimes(2);
    expect(ffmpeg.load.mock.calls[1][0].coreURL).toMatch(/^app:\/\/openreel\/ffmpeg-vidstab\//);
  });

  it("does not let a disposed worker replace a new one after a late failure", async () => {
    vi.stubGlobal("location", new URL("https://editor.example.test/"));
    const engine = getVidstabEngine();
    let fail!: (error: Error) => void;
    ffmpeg.load.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const pending = engine.load();
    await vi.waitFor(() => expect(ffmpeg.load).toHaveBeenCalledOnce());
    engine.dispose();
    await engine.load();
    fail(new Error("Old worker stopped"));
    await expect(pending).rejects.toThrow("Old worker stopped");
    expect(engine.isLoaded()).toBe(true);
    expect(ffmpeg.terminate).toHaveBeenCalledOnce();
  });
});
