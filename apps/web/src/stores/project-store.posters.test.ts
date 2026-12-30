import "../test/install-local-storage-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { autoSaveManager, serializeProjectForAutoSave } from "../services/auto-save";
import { loadProjectMedia } from "../services/media-storage";
import { projectManager } from "../services/project-manager";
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

function recover(count: number) {
  const project = createEmptyProject("Saved edit");
  const items = Array.from({ length: count }, (_, i) => ({
    id: String(i), name: i + ".mp4", type: "video", blob: null, thumbnailUrl: null,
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
