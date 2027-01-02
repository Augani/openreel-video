import "../test/install-local-storage-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { autoSaveManager, serializeProjectForAutoSave } from "../services/auto-save";
import { loadProjectMedia } from "../services/media-storage";
import { projectManager } from "../services/project-manager";
import { getMediaBridge } from "../bridges/media-bridge";
import { generateThumbnailFromBlob } from "../utils/media-recovery";
import { createEmptyProject } from "./project/project-helpers";
import { useProjectStore } from "./project-store";
import { useTimelineStore } from "./timeline-store";
import { useUIStore } from "./ui-store";

vi.mock("../services/media-storage", async original => ({
  ...await original<typeof import("../services/media-storage")>(), loadProjectMedia: vi.fn(),
}));
vi.mock("../utils/media-recovery", async original => ({
  ...await original<typeof import("../utils/media-recovery")>(), generateThumbnailFromBlob: vi.fn(),
}));

const decode = vi.mocked(generateThumbnailFromBlob);
const current = () => useProjectStore.getState().project;
const revoke = vi.fn();
const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

function recover(count: number, aspect?: number | number[]) {
  const project = createEmptyProject("Saved edit");
  const items = Array.from({ length: count }, (_, i) => ({
    id: String(i), name: i + ".mp4", type: "video", blob: null, thumbnailUrl: null,
    interpretation: aspect ? { pixelAspectRatio: Array.isArray(aspect) ? aspect[i] : aspect } : undefined,
    metadata: { width: 640, height: 360, duration: 2, frameRate: 30 },
  } as MediaItem));
  const files = items.map(({ id, metadata }) => ({
    id, metadata, projectId: project.id, blob: new Blob([id], { type: "video/mp4" }),
  }));
  vi.mocked(loadProjectMedia).mockResolvedValue(files);
  vi.spyOn(autoSaveManager, "recover").mockResolvedValue({
    ...project, mediaLibrary: { ...project.mediaLibrary, items },
  });
  return useProjectStore.getState().recoverFromAutoSave("saved");
}

beforeEach(async () => {
  vi.useFakeTimers();
  decode.mockReset();
  revoke.mockClear();
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
  vi.spyOn(projectManager, "addToRecent").mockResolvedValue();
  vi.spyOn(autoSaveManager, "initialize").mockResolvedValue();
  vi.spyOn(autoSaveManager, "isInitialized").mockReturnValue(true);
  vi.spyOn(autoSaveManager, "start").mockImplementation(() => {});
  vi.spyOn(autoSaveManager, "markDirty").mockImplementation(() => {});
  await useProjectStore.getState().initializeAutoSave();
  useProjectStore.getState().loadProject(createEmptyProject("Current edit"));
  vi.spyOn(useProjectStore.getState(), "forceSave").mockResolvedValue();
  useTimelineStore.setState({ playbackLockedReason: null, isScrubbing: false, playbackState: "stopped" });
  useUIStore.setState({ exportState: { ...useUIStore.getState().exportState, isExporting: false } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("video posters after autosave recovery", () => {
  it("opens before decoding, then merges a batch without dirtying a newer edit", async () => {
    let finish!: (url: string) => void;
    decode.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce("blob:1")
      .mockRejectedValueOnce(new Error("Bad media"))
      .mockResolvedValueOnce("blob:3");
    await expect(recover(4)).resolves.toBe(true);
    expect(current().mediaLibrary.items[0].blob).toBeInstanceOf(Blob);
    expect(decode).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(decode).toHaveBeenCalledTimes(4);
    const dirty = vi.mocked(autoSaveManager.markDirty).mockClear();
    useProjectStore.setState({ project: { ...current(), name: "Edit made while decoding" } });
    const edited = serializeProjectForAutoSave(current());
    expect(dirty).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(300);
    expect(current().mediaLibrary.items.map(item => item.thumbnailUrl)).toEqual([null, "blob:1", null, "blob:3"]);
    finish("blob:0");
    await vi.advanceTimersByTimeAsync(0);
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBe("blob:0");
    expect(serializeProjectForAutoSave(current())).toBe(edited);
    expect(dirty).toHaveBeenCalledOnce();
    expect(useProjectStore.getState().actionHistory.canUndo()).toBe(false);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("opens interpreted video before the filmstrip and uses the corrected frame as its poster", async () => {
    const finish: (() => void)[] = [];
    const frames = Array.from({ length: 10 }, (_, i) => ({ timestamp: i / 5, dataUrl: "data:correct-" + i }));
    const strips = vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia")
      .mockImplementation(() => new Promise(resolve => finish.push(() => resolve(frames))));
    await expect(recover(4, 4 / 3)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(finish).toHaveLength(2);
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBeNull();
    expect(strips).toHaveBeenCalledWith(current().mediaLibrary.items[0].blob, "video", { pixelAspect: 4 / 3 });

    useTimelineStore.setState({ isScrubbing: true });
    finish[0]();
    finish[1]();
    await vi.advanceTimersByTimeAsync(400);
    expect(finish).toHaveLength(2);
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBeNull();
    useTimelineStore.setState({ isScrubbing: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(finish).toHaveLength(4);
    finish[2]();
    finish[3]();
    await vi.advanceTimersByTimeAsync(300);
    expect(strips).toHaveBeenCalledTimes(4);
    expect(decode).not.toHaveBeenCalled();
    for (const item of current().mediaLibrary.items) {
      expect(item.thumbnailUrl).toBe("data:correct-0");
      expect(item.thumbnailPixelAspect).toBe(4 / 3);
      expect(item.filmstripThumbnails).toEqual(frames.map(t => ({ timestamp: t.timestamp, url: t.dataUrl })));
    }
  });

  it("tries one poster if the interpreted filmstrip fails, without marking it as a saved filmstrip", async () => {
    const strips = vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockResolvedValue([]);
    decode.mockResolvedValueOnce("blob:fallback");
    await expect(recover(1, 4 / 3)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(strips).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledWith(
      current().mediaLibrary.items[0].blob, "video", expect.any(AbortSignal), 4 / 3, expect.objectContaining({ releaseDecoder: expect.any(Function) }),
    );
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBe("blob:fallback");
    expect(current().mediaLibrary.items[0].thumbnailPixelAspect).toBeUndefined();

    strips.mockResolvedValueOnce([{ timestamp: 0, dataUrl: "data:square" }]);
    const project = current();
    const items = project.mediaLibrary.items.map(item => ({ ...item, interpretation: undefined }));
    useProjectStore.setState({ project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } });
    await vi.advanceTimersByTimeAsync(200);
    expect(strips).toHaveBeenLastCalledWith(items[0].blob, "video", { pixelAspect: 1 });
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBe("data:square");
  });

  it("shares two slots between ordinary posters and filmstrips in a mixed bin", async () => {
    let active = 0, peak = 0;
    const encode = async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
    };
    const strips = vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockImplementation(async () => {
      await encode();
      return [{ timestamp: 0, dataUrl: "data:correct" }];
    });
    decode.mockImplementation(async () => { await encode(); return "blob:ordinary"; });
    await expect(recover(8, [4 / 3, 4 / 3, 1, 1, 4 / 3, 1, 1, 4 / 3])).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(peak).toBe(2);
    expect(strips).toHaveBeenCalledTimes(4);
    expect(decode).toHaveBeenCalledTimes(4);
    expect(current().mediaLibrary.items.map(item => item.thumbnailUrl)).toEqual([
      "data:correct", "data:correct", "blob:ordinary", "blob:ordinary",
      "data:correct", "blob:ordinary", "blob:ordinary", "data:correct",
    ]);
  });

  it("does not wait for idle time when one pair of decoders can cover the entire bin", async () => {
    vi.stubGlobal("requestIdleCallback", vi.fn());
    decode.mockResolvedValue("blob:ready");
    await expect(recover(2)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(current().mediaLibrary.items.map(item => item.thumbnailUrl)).toEqual(["blob:ready", "blob:ready"]);
  });

  it("gives the editor idle time but shows the first poster without a second batch delay", async () => {
    vi.stubGlobal("requestIdleCallback", (callback: () => void, options: { timeout: number }) =>
      setTimeout(callback, options.timeout));
    let finish!: (url: string) => void;
    decode.mockResolvedValueOnce("blob:first")
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(null);

    await expect(recover(3)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(149);
    expect(decode).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(current().mediaLibrary.items.map(item => item.thumbnailUrl)).toEqual(["blob:first", null, null]);
    finish("blob:second");
    await vi.advanceTimersByTimeAsync(0);
    expect(current().mediaLibrary.items[1].thumbnailUrl).toBe("blob:second");
  });

  it("limits overlapping seeks and JPEGs and pauses updates during scrubbing", async () => {
    const jobs: { release: () => void; finish: () => void }[] = [];
    decode.mockImplementation((_blob, _type, _signal, _aspect, batch) => new Promise(resolve => {
      const id = jobs.length;
      jobs.push({ release: batch!.releaseDecoder, finish: () => resolve("blob:" + id) });
    }));
    await expect(recover(7)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs).toHaveLength(2);

    // Hold further seeks until the first poster is ready.
    jobs[0].release();
    jobs[1].release();
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs).toHaveLength(2);
    jobs[0].finish();
    jobs[1].finish();
    await vi.advanceTimersByTimeAsync(2);
    expect(jobs).toHaveLength(4);

    // After that, at most four jobs may await JPEG callbacks.
    jobs[2].release();
    jobs[2].release(); // Cleanup must not release another decoder.
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs).toHaveLength(5);
    jobs[3].release();
    jobs[4].release();
    await vi.advanceTimersByTimeAsync(0);
    jobs[5].release();
    await vi.advanceTimersByTimeAsync(300);
    expect(jobs).toHaveLength(6);

    useTimelineStore.setState({ isScrubbing: true });
    for (const job of jobs.slice(2).reverse()) job.finish();
    await vi.advanceTimersByTimeAsync(300);
    expect(jobs).toHaveLength(6);
    expect(current().mediaLibrary.items.slice(2).every(item => !item.thumbnailUrl)).toBe(true);

    useTimelineStore.setState({ isScrubbing: false });
    await vi.advanceTimersByTimeAsync(300);
    expect(jobs).toHaveLength(7);
    jobs[6].finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(current().mediaLibrary.items.map(item => item.thumbnailUrl))
      .toEqual(Array.from({ length: 7 }, (_, i) => "blob:" + i));
  });

  it("uses the latest aspect when the editor resets a pending interpretation", async () => {
    let finish!: () => void;
    const strips = vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockImplementation(() =>
      new Promise(resolve => { finish = () => resolve([{ timestamp: 0, dataUrl: "data:outdated" }]); }));
    decode.mockResolvedValueOnce("blob:square");
    await expect(recover(1, 4 / 3)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    const project = current();
    const [item] = project.mediaLibrary.items;
    const items = [{ ...item, interpretation: undefined }];
    useProjectStore.setState({ project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } });
    finish();
    await vi.advanceTimersByTimeAsync(300);
    expect(strips).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledWith(item.blob, "video", expect.any(AbortSignal), 1,
      expect.objectContaining({ releaseDecoder: expect.any(Function) }));
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBe("blob:square");
    expect(current().mediaLibrary.items[0].filmstripThumbnails).toBeUndefined();
  });

  it("drops a previous filmstrip even if the same files and project are reopened", async () => {
    const finish: Array<(url: string) => void> = [];
    const strips = vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockImplementation(() =>
      new Promise(resolve => finish.push(dataUrl => resolve([{ timestamp: 0, dataUrl }]))));
    await expect(recover(1, 4 / 3)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    useProjectStore.getState().loadProject({ ...current() });
    finish[0]("data:old");
    await vi.advanceTimersByTimeAsync(100);
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBeNull();
    expect(strips).toHaveBeenCalledTimes(2);
    finish[1]("data:current");
    await vi.advanceTimersByTimeAsync(200);
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBe("data:current");
    expect(decode).not.toHaveBeenCalled();
  });

  it("bounds decoders, pauses for the editor and skips removed or relinked files", async () => {
    const finish: Array<(url: string) => void> = [];
    decode.mockImplementation(() => new Promise(resolve => finish.push(resolve)));
    await expect(recover(5)).resolves.toBe(true);
    useTimelineStore.setState({ playbackState: "playing" });
    await vi.advanceTimersByTimeAsync(500);
    expect(decode).not.toHaveBeenCalled();
    useTimelineStore.setState({ playbackState: "stopped" });
    await vi.advanceTimersByTimeAsync(200);
    expect(finish).toHaveLength(2);
    useTimelineStore.setState({ isScrubbing: true });
    finish[0]("blob:removed");
    finish[1]("blob:relinked");
    await vi.advanceTimersByTimeAsync(500);
    expect(finish).toHaveLength(2);
    expect(current().mediaLibrary.items[0].thumbnailUrl).toBeNull();
    const project = current();
    const [, second, , fourth, fifth] = project.mediaLibrary.items;
    const items = [{ ...second, blob: new Blob(["new"]) }, { ...fourth, thumbnailUrl: "data:keep" }, fifth];
    useProjectStore.setState({ project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } });
    useTimelineStore.setState({ isScrubbing: false });
    useUIStore.setState({ exportState: { ...useUIStore.getState().exportState, isExporting: true } });
    await vi.advanceTimersByTimeAsync(500);
    expect(finish).toHaveLength(2);
    useUIStore.setState({ exportState: { ...useUIStore.getState().exportState, isExporting: false } });
    await vi.advanceTimersByTimeAsync(200);
    expect(finish).toHaveLength(3);
    expect(decode.mock.calls[2][0]).toBe(fifth.blob);
    finish[2]("blob:4");
    await vi.advanceTimersByTimeAsync(0);
    expect(current().mediaLibrary.items.map(item => item.thumbnailUrl)).toEqual([null, "data:keep", "blob:4"]);
    expect(revoke.mock.calls.flat().sort()).toEqual(["blob:relinked", "blob:removed"]);
  });

  it("aborts even on reopening the same project and releases all unpublished URLs", async () => {
    let finish!: (url: string) => void;
    decode.mockResolvedValueOnce("blob:queued")
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await expect(recover(2)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    const signal = decode.mock.calls[1][2];
    expect(signal?.aborted).toBe(false);
    useProjectStore.getState().loadProject({ ...current() });
    const replacement = current();
    expect(signal?.aborted).toBe(true);
    finish("blob:late");
    await vi.advanceTimersByTimeAsync(500);
    expect(current()).toBe(replacement);
    expect(revoke.mock.calls.flat().sort()).toEqual(["blob:late", "blob:queued"]);
  });

  it("never starts work for a recovery that fails to save the open project", async () => {
    vi.mocked(useProjectStore.getState().forceSave).mockRejectedValue(new Error("Storage full"));
    await expect(recover(2)).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(decode).not.toHaveBeenCalled();
    expect(current().name).toBe("Current edit");
  });
});
