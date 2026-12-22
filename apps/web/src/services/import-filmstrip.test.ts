import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem, Project } from "@openreel/core";
import { scheduleFilmstrip } from "./import-filmstrip";

const env = vi.hoisted(() => ({
  project: {} as Project,
  video: { playbackState: "paused", isScrubbing: false },
  exporting: false,
  pending: new Set<string>(),
  proxy: null as Blob | null,
  generate: vi.fn(),
}));
vi.mock("../stores/project-store", () => ({
  useProjectStore: {
    getState: () => env,
    setState: ({ project }: { project: Project }) => { env.project = project; },
  },
}));
vi.mock("../stores/timeline-store", () => ({ useTimelineStore: { getState: () => env.video } }));
vi.mock("../stores/ui-store", () => ({ useUIStore: { getState: () => ({ exportState: { isExporting: env.exporting } }) } }));
vi.mock("../bridges/media-bridge", () => ({ getMediaBridge: () => ({ generateThumbnailsForMedia: env.generate }) }));
vi.mock("../stores/preview-proxy-store", () => ({
  previewProxyCache: {
    resolve: (_: string, media: MediaItem) => env.proxy ? { ...media, blob: env.proxy } : media,
    isPreparing: (_: string, id: string) => env.pending.has(id),
  },
}));

const media = (id: string): MediaItem => ({
  id, name: id + ".mp4", type: "video", fileHandle: null, blob: new Blob([id]), waveformData: null,
  metadata: { width: 3840, height: 2160, frameRate: 30, duration: 30, sampleRate: 48000, codec: "avc", channels: 2, fileSize: 80000000 },
  thumbnailUrl: "blob:poster", filmstripThumbnails: [{ timestamp: 0, url: "blob:poster" }],
});
const thumbs = [{ timestamp: 0, dataUrl: "blob:start" }, { timestamp: 2, dataUrl: "blob:next" }];
const items = () => env.project.mediaLibrary.items;
const run = () => vi.advanceTimersByTimeAsync(1000);
const revoke = vi.fn();
const previous = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

beforeEach(() => {
  vi.useFakeTimers();
  env.project = { id: "project", mediaLibrary: { items: [media("one"), media("two")] } } as Project;
  env.pending.clear();
  env.video = { playbackState: "paused", isScrubbing: false };
  env.exporting = false;
  env.proxy = null;
  env.generate.mockReset().mockResolvedValue(thumbs);
  Object.defineProperty(URL, "revokeObjectURL", { value: revoke.mockReset(), configurable: true });
});

afterEach(async () => {
  env.project = { ...env.project, id: "closed" };
  await run();
  vi.useRealTimers();
  if (previous) Object.defineProperty(URL, "revokeObjectURL", previous);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("large video filmstrips", () => {
  it("lets other files go first and reuses a finished preview without changing the original", async () => {
    const [a, b] = items();
    env.pending.add(a.id);
    scheduleFilmstrip("project", a);
    scheduleFilmstrip("project", b);
    await run();
    expect(env.generate).toHaveBeenCalledOnce();
    expect(env.generate).toHaveBeenCalledWith(b.blob, "video");
    env.pending.clear();
    env.proxy = new Blob(["proxy"]);
    await run();
    expect(env.generate).toHaveBeenLastCalledWith(env.proxy, "video");
    expect(items()[0].blob).toBe(a.blob);
    expect(items()[0].thumbnailUrl).toBe("blob:poster");
    expect(items()[0].filmstripThumbnails).toHaveLength(2);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("defers during playback, scrubbing and export, then falls back from a bad preview", async () => {
    const [item] = items();
    env.proxy = new Blob(["bad"]);
    env.generate.mockRejectedValueOnce(new Error("unreadable"));
    scheduleFilmstrip("project", item);
    env.video.playbackState = "playing";
    await run();
    env.video = { playbackState: "paused", isScrubbing: true };
    await run();
    env.video.isScrubbing = false;
    env.exporting = true;
    await run();
    expect(env.generate).not.toHaveBeenCalled();
    env.exporting = false;
    await run();
    expect(env.generate).toHaveBeenLastCalledWith(item.blob, "video");
    expect(items()[0].filmstripThumbnails).toHaveLength(2);
  });

  it("releases results that arrive after relink and serializes a batch", async () => {
    const [a, b] = items();
    let finish!: (value: typeof thumbs) => void;
    env.generate.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    scheduleFilmstrip("project", a);
    scheduleFilmstrip("project", b);
    await run();
    expect(env.generate).toHaveBeenCalledTimes(1);
    const replacement = media(a.id);
    env.project = { ...env.project, mediaLibrary: { items: [replacement, b] } };
    finish([{ timestamp: 1, dataUrl: "blob:orphan" }, { timestamp: 2, dataUrl: "blob:poster" }]);
    await run();
    expect(items()[0]).toBe(replacement);
    expect(revoke).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:orphan");
    expect(env.generate).toHaveBeenCalledTimes(2);
    expect(items()[1].filmstripThumbnails).toHaveLength(2);
  });

  it("drops a job after project close or manual poster change", async () => {
    const [a, b] = items();
    scheduleFilmstrip("unloaded", a);
    scheduleFilmstrip("project", b);
    env.project = { ...env.project, mediaLibrary: { items: [a, { ...b, thumbnailUrl: "blob:custom" }] } };
    await run();
    expect(env.generate).not.toHaveBeenCalled();
    expect(items()[1].thumbnailUrl).toBe("blob:custom");
  });
});
