import { afterEach, describe, expect, it, vi } from "vitest";
import { mixAudioTracks } from "./screen-recorder";

class FakeMediaStream {
  constructor(readonly tracks: unknown[] = []) {}
  getAudioTracks() {
    return this.tracks;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mixAudioTracks", () => {
  it("passes a single track through without an audio context", () => {
    const track = { id: "mic" } as unknown as MediaStreamTrack;
    const createContext = vi.fn();
    const mixed = mixAudioTracks([track], createContext);
    expect(mixed.track).toBe(track);
    expect(createContext).not.toHaveBeenCalled();
    mixed.close();
  });

  it("mixes system audio and the microphone into one track and closes the context", () => {
    vi.stubGlobal("MediaStream", FakeMediaStream);
    const out = { id: "mixed" };
    const connect = vi.fn();
    const sources: unknown[] = [];
    const context = {
      createMediaStreamDestination: () => ({ stream: new FakeMediaStream([out]) }),
      createMediaStreamSource: (stream: FakeMediaStream) => {
        sources.push(stream.tracks[0]);
        return { connect };
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
    const system = { id: "system" } as unknown as MediaStreamTrack;
    const mic = { id: "mic" } as unknown as MediaStreamTrack;

    const mixed = mixAudioTracks([system, mic], () => context as unknown as AudioContext);

    expect(mixed.track).toBe(out);
    expect(sources).toEqual([system, mic]);
    expect(connect).toHaveBeenCalledTimes(2);
    mixed.close();
    expect(context.close).toHaveBeenCalled();
  });
});
