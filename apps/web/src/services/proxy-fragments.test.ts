import { beforeEach, describe, expect, it, vi } from "vitest";
import { supportsProxyFragments } from "./proxy-fragments";

const track = vi.hoisted(() => ({
  rotation: 0,
  codec: "avc",
  getFirstTimestamp: vi.fn(async () => 0),
}));
const input = vi.hoisted(() => ({
  videos: vi.fn(),
  audio: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("mediabunny", () => ({
  MP4: {}, QTFF: {}, BlobSource: class {},
  Input: class {
    getVideoTracks = input.videos;
    getAudioTracks = input.audio;
    dispose = input.dispose;
  },
}));
const supports = (name = "clip.MP4", signal = new AbortController().signal) =>
  supportsProxyFragments(new File(["data"], name), signal);

describe("eligibility for early proxy frames", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    input.videos.mockResolvedValue([track]);
    input.audio.mockResolvedValue([{}]);
  });

  it("accepts a single AVC or HEVC video from zero, with or without audio", async () => {
    await expect(supports()).resolves.toBe(true);
    input.videos.mockResolvedValue([{ ...track, codec: "hevc" }]);
    input.audio.mockResolvedValue([]);
    await expect(supports("phone.mov")).resolves.toBe(true);
    expect(input.dispose).toHaveBeenCalledTimes(2);
  });

  it.each([0.416, -0.4, NaN])("refuses an offset or unknown first video timestamp of %s", async offset => {
    track.getFirstTimestamp.mockResolvedValueOnce(offset);
    await expect(supports()).resolves.toBe(false);
    expect(input.dispose).toHaveBeenCalledOnce();
  });

  it("leaves ambiguous stream selection and rotated footage to the existing proxy path", async () => {
    for (const videos of [[], [track, track], [{ ...track, rotation: 90 }], [{ ...track, codec: "prores" }]]) {
      input.videos.mockResolvedValueOnce(videos);
      await expect(supports()).resolves.toBe(false);
    }
    input.audio.mockResolvedValue([{}, {}]);
    await expect(supports()).resolves.toBe(false);
  });

  it("skips unsupported inputs, canceled jobs and malformed containers", async () => {
    await expect(supports("movie.mkv")).resolves.toBe(false);
    const controller = new AbortController();
    controller.abort();
    await expect(supports("video.mp4", controller.signal)).resolves.toBe(false);
    expect(input.videos).not.toHaveBeenCalled();
    input.videos.mockRejectedValueOnce(new Error("bad container"));
    await expect(supports()).resolves.toBe(false);
    expect(input.dispose).toHaveBeenCalledOnce();
  });

  it("disposes a probe exactly once if canceled while reading the first timestamp", async () => {
    const controller = new AbortController();
    track.getFirstTimestamp.mockImplementationOnce(async () => {
      controller.abort();
      return 0;
    });
    await expect(supports("movie.mp4", controller.signal)).resolves.toBe(false);
    expect(input.dispose).toHaveBeenCalledOnce();
  });
});
