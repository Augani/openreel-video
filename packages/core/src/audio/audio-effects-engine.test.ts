import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioEffectsEngine } from "./audio-effects-engine";
import { AudioEngine } from "./audio-engine";

describe("audio context ownership", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses one output context for the mixer and its effects, closing it once", async () => {
    const close = vi.fn();
    const create = vi.fn(() => ({
      close,
      createGain: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    }));
    vi.stubGlobal("AudioContext", create);
    const mixer = new AudioEngine();
    await mixer.initialize();
    expect(create).toHaveBeenCalledTimes(1);
    await mixer.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes its own output when replaced and leaves a caller's context open", async () => {
    const close = vi.fn();
    vi.stubGlobal("AudioContext", vi.fn(() => ({ close })));
    const effects = new AudioEffectsEngine();
    await effects.initialize();
    const shared = { close: vi.fn() } as unknown as AudioContext;
    await effects.initialize(shared);
    expect(close).toHaveBeenCalledTimes(1);
    expect(effects.getAudioContext()).toBe(shared);
    await effects.dispose();
    expect(shared.close).not.toHaveBeenCalled();
  });

  it("leaves the timeline running when suspending or disposing a shared mixer", async () => {
    const disconnect = vi.fn();
    const shared = {
      state: "running", sampleRate: 48000, close: vi.fn(), suspend: vi.fn(),
      createGain: () => ({ connect: vi.fn(), disconnect }),
    } as unknown as AudioContext;
    const create = vi.fn();
    vi.stubGlobal("AudioContext", create);
    const mixer = new AudioEngine();
    await mixer.initialize(shared);
    expect(mixer.getAudioContext()).toBe(shared);
    expect(create).not.toHaveBeenCalled();
    await mixer.suspend();
    await mixer.dispose();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(shared.close).not.toHaveBeenCalled();
    expect(shared.suspend).not.toHaveBeenCalled();
  });

  it.each([
    { sampleRate: 44100, state: "running" },
    { sampleRate: 48000, state: "closed" },
  ])("opens a dedicated output for an incompatible playback clock ($sampleRate, $state)", async (clock) => {
    const close = vi.fn();
    const create = vi.fn(() => ({ close, createGain: () => ({ connect: vi.fn() }) }));
    vi.stubGlobal("AudioContext", create);
    const mixer = new AudioEngine();
    await mixer.initialize(clock as AudioContext);
    expect(create).toHaveBeenCalledWith({ sampleRate: 48000, latencyHint: "interactive" });
    await mixer.dispose();
    expect(close).toHaveBeenCalledOnce();
  });
});

const createAudioBuffer = (samples: Float32Array): AudioBuffer =>
  ({
    length: samples.length,
    duration: samples.length / 48000,
    sampleRate: 48000,
    numberOfChannels: 1,
    getChannelData: () => samples,
  }) as unknown as AudioBuffer;

describe("AudioEffectsEngine noise profiles", () => {
  it("learns variance data needed for spectral noise reduction", async () => {
    const samples = new Float32Array(4096);
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = Math.sin(index * 0.13) * 0.08 + Math.sin(index * 0.41) * 0.03;
    }

    const engine = new AudioEffectsEngine({} as AudioContext);
    await engine.initialize({} as AudioContext);

    const profile = await engine.learnNoiseProfile(createAudioBuffer(samples), "noise");

    expect(profile.frequencyBins.length).toBe(profile.magnitudes.length);
    expect(profile.standardDeviations?.length).toBe(profile.magnitudes.length);
    expect(profile.fftSize).toBe(2048);
  });
});
