import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEngineStore } from "./engine-store";

const setup = vi.hoisted(() => {
  const video = { initialize: vi.fn(), setCacheConfig: vi.fn(), setMaxVideoElements: vi.fn() };
  const audio = { initialize: vi.fn() };
  const context = {};
  const playback = {
    initialize: vi.fn(),
    getMasterClock: () => ({ getAudioContext: () => context }),
  };
  const modules = {
    getVideoEngine: () => video,
    getAudioEngine: () => audio,
    getPlaybackController: vi.fn(() => playback),
    getExportEngine: () => ({ initialize: vi.fn() }),
    getPhotoEngine: () => ({}),
    titleEngine: { initialize: vi.fn() },
    graphicsEngine: {},
    getMediaMemoryBudget: () => ({ videoFrameBytes: 100 }),
    subscribeMediaMemoryBudget: vi.fn(),
    getMemoryGovernor: () => ({
      policy: { maxDecoderElements: 3 },
      registerConsumer: vi.fn(), subscribe: vi.fn(), start: vi.fn(),
    }),
  };
  const listeners: Array<(engines: typeof modules) => void> = [];
  return { modules, context, playback, video, audio, listeners };
});

vi.mock("../services/content-fill-cache", () => ({}));
vi.mock("../services/lazy-engines", () => ({
  loadEngineModules: async () => {
    setup.listeners.forEach(use => use(setup.modules));
    return setup.modules;
  },
  onEngineModulesLoaded: (use: (engines: typeof setup.modules) => void) => setup.listeners.push(use),
}));

describe("starting the editor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEngineStore.setState(useEngineStore.getInitialState());
  });

  it("loads video while opening the audio device, then connects playback once", async () => {
    const { modules, context, playback, video, audio } = setup;
    let finish!: () => void;
    video.initialize.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const warmup = useEngineStore.getState().initialize();
    await vi.waitFor(() => expect(modules.getPlaybackController).toHaveBeenCalledOnce());
    expect(video.initialize.mock.invocationCallOrder[0]).toBeLessThan(modules.getPlaybackController.mock.invocationCallOrder[0]);
    expect(playback.initialize).not.toHaveBeenCalled();
    expect(useEngineStore.getState().initialized).toBe(false);
    expect(useEngineStore.getState().titleEngine).toBe(modules.titleEngine);
    const immediateClick = useEngineStore.getState().initialize();
    finish();
    await Promise.all([warmup, immediateClick]);
    expect(video.initialize).toHaveBeenCalledOnce();
    expect(audio.initialize).toHaveBeenCalledWith(context);
    expect(playback.initialize).toHaveBeenCalledOnce();
    expect(playback.initialize).toHaveBeenCalledWith(video, audio);
    expect(modules.titleEngine.initialize).not.toHaveBeenCalled();
    expect(useEngineStore.getState()).toMatchObject({ initialized: true, initializing: false, initError: null });
  });

  it("keeps retries from racing a pending decoder when the audio device fails", async () => {
    const { modules, video } = setup;
    let finish!: () => void;
    video.initialize.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const failure = new Error("No audio device");
    modules.getPlaybackController.mockImplementationOnce(() => { throw failure; });
    const warmup = useEngineStore.getState().initialize().catch(error => error);
    await vi.waitFor(() => expect(modules.getPlaybackController).toHaveBeenCalledOnce());
    expect(useEngineStore.getState().initializing).toBe(true);
    await useEngineStore.getState().initialize();
    expect(video.initialize).toHaveBeenCalledOnce();
    finish();
    expect(await warmup).toBe(failure);
    expect(useEngineStore.getState()).toMatchObject({ initializing: false, initError: failure.message });
    await useEngineStore.getState().initialize();
    expect(useEngineStore.getState().initialized).toBe(true);
  });

  it.each(["video", "audio"])("allows retry if %s setup fails", async stage => {
    if (stage === "video") setup.video.initialize.mockRejectedValueOnce(new Error("failed"));
    else setup.modules.getPlaybackController.mockImplementationOnce(() => { throw new Error("failed"); });
    await expect(useEngineStore.getState().initialize()).rejects.toThrow("failed");
    expect(useEngineStore.getState()).toMatchObject({ initialized: false, initializing: false, initError: "failed" });
    expect(setup.playback.initialize).not.toHaveBeenCalled();
    await useEngineStore.getState().initialize();
    expect(setup.playback.initialize).toHaveBeenCalledOnce();
    expect(useEngineStore.getState().initialized).toBe(true);
  });
});
