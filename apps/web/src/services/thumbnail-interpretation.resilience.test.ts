import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem, Project } from "@openreel/core";
import { createEmptyProject } from "../stores/project/project-helpers";
import {
  refreshStaleThumbnails,
  resetThumbnailRefreshState,
  THUMBNAIL_CONCURRENCY,
  THUMBNAIL_RETRY_BACKOFF_MS,
} from "./thumbnail-interpretation";

const video = (extra: Partial<MediaItem> = {}): MediaItem => ({
  id: "m1", name: "m1.mp4", type: "video", fileHandle: null, blob: new Blob(["v"]),
  metadata: { duration: 5, width: 1440, height: 1080, frameRate: 25, codec: "h264", sampleRate: 0, channels: 0, fileSize: 1 },
  thumbnailUrl: "old-0", waveformData: null,
  filmstripThumbnails: [{ timestamp: 0, url: "old-0" }],
  interpretation: { pixelAspectRatio: 4 / 3 },
  ...extra,
});
function harness(items: MediaItem[]) {
  let project: Project = { ...createEmptyProject("T"), mediaLibrary: { items } };
  return {
    handle: { getProject: () => project, setProject: (p: Project) => { project = p; } },
    set: (patch: Partial<MediaItem>) => {
      project = { ...project, mediaLibrary: { items: [{ ...project.mediaLibrary.items[0], ...patch }] } };
    },
    item: () => project.mediaLibrary.items[0],
  };
}
function bridge() {
  return {
    generateThumbnailsForMedia: vi.fn(async (_f: File | Blob, _t: "video" | "audio" | "image", o?: { pixelAspect?: number }) => [
      { timestamp: 0, dataUrl: `new-${o?.pixelAspect ?? 1}` },
    ]),
  };
}

describe("thumbnail refresh resilience", () => {
  beforeEach(() => {
    resetThumbnailRefreshState();
    vi.useRealTimers();
  });

  afterEach(() => { vi.useRealTimers(); });

  it("retries a failed regeneration after the backoff", async () => {
    vi.useFakeTimers();
    const h = harness([video()]);
    const b = bridge();
    b.generateThumbnailsForMedia.mockResolvedValueOnce([]);
    await refreshStaleThumbnails(h.handle, b);
    await refreshStaleThumbnails(h.handle, b);
    expect(b.generateThumbnailsForMedia).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(THUMBNAIL_RETRY_BACKOFF_MS + 1);
    await refreshStaleThumbnails(h.handle, b);
    expect(b.generateThumbnailsForMedia).toHaveBeenCalledTimes(2);
    expect(h.item().thumbnailUrl).toBe(`new-${4 / 3}`);
    vi.useRealTimers();
  });

  it("retries immediately when the item's blob changes", async () => {
    const h = harness([video()]);
    const b = bridge();
    b.generateThumbnailsForMedia.mockResolvedValueOnce([]);
    await refreshStaleThumbnails(h.handle, b);
    h.set({ blob: new Blob(["relinked"]) });
    await refreshStaleThumbnails(h.handle, b);
    expect(b.generateThumbnailsForMedia).toHaveBeenCalledTimes(2);
    expect(h.item().thumbnailUrl).toBe(`new-${4 / 3}`);
  });

  it("shares the decoder limit when publishing a strip triggers the media subscription again", async () => {
    vi.useFakeTimers();
    const items = Array.from({ length: 12 }, (_, i) => video({ id: String(i) }));
    const h = harness(items);
    let active = 0, peak = 0;
    const generateThumbnailsForMedia = vi.fn(async (_source: Blob) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 10));
      active--;
      return [{ timestamp: 0, dataUrl: "ready" }];
    });
    const b = { generateThumbnailsForMedia };
    const set = h.handle.setProject;
    h.handle.setProject = vi.fn(project => {
      set(project);
      void refreshStaleThumbnails(h.handle, b);
    });
    const done = refreshStaleThumbnails(h.handle, b);
    await vi.runAllTimersAsync();
    await done;
    expect(peak).toBe(THUMBNAIL_CONCURRENCY);
    expect(generateThumbnailsForMedia).toHaveBeenCalledTimes(items.length);
    expect(new Set(generateThumbnailsForMedia.mock.calls.map(args => args[0]))).toEqual(new Set(items.map(m => m.blob)));
    expect(h.handle.getProject().mediaLibrary.items.every(item => item.thumbnailUrl === "ready")).toBe(true);
    expect(vi.mocked(h.handle.setProject).mock.calls.length).toBeLessThan(items.length);
  });

  it("drops removed work and processes a relink that arrives while both decoders are busy", async () => {
    vi.useFakeTimers();
    const [first, second, removed] = ["a", "b", "c"].map(id => video({ id }));
    const replacement = video({ id: first.id, name: "Relinked" });
    const h = harness([first, second, removed]);
    const seen: Blob[] = [];
    const b = {
      generateThumbnailsForMedia: async (source: Blob) => {
        seen.push(source);
        await new Promise(resolve => setTimeout(resolve, 10));
        return [{ timestamp: 0, dataUrl: source === replacement.blob ? "current" : "old" }];
      },
    };
    const pending = refreshStaleThumbnails(h.handle, b);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([first.blob, second.blob]);
    const edit = { ...h.handle.getProject(), name: "Edited", mediaLibrary: { items: [replacement, second] } };
    h.handle.setProject(edit);
    const relink = refreshStaleThumbnails(h.handle, b);
    await vi.runAllTimersAsync();
    await Promise.all([pending, relink]);
    expect(seen).toEqual([first.blob, second.blob, replacement.blob]);
    expect(h.handle.getProject().name).toBe("Edited");
    expect(h.item()).toMatchObject({ name: "Relinked", thumbnailUrl: "current", thumbnailPixelAspect: 4 / 3 });
  });

  it("never runs more than the concurrency limit at once", async () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => video({ id }));
    const h = harness(items);
    let active = 0;
    let peak = 0;
    const b = {
      generateThumbnailsForMedia: vi.fn(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return [{ timestamp: 0, dataUrl: "n" }];
      }),
    };
    await refreshStaleThumbnails(h.handle, b);
    expect(b.generateThumbnailsForMedia).toHaveBeenCalledTimes(5);
    expect(peak).toBe(THUMBNAIL_CONCURRENCY);
  });
});
