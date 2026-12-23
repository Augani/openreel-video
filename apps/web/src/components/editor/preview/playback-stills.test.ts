import { describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { createBitmapCache } from "./bitmap-cache";
import { createPlaybackStills } from "./playback-stills";

const image = (id: string, startTime: number, blob = new Blob(), exposure?: number) => ({
  clip: { id, startTime, duration: 1 },
  trackIndex: 0,
  clipIndex: 0,
  mediaItem: {
    id, blob, type: "image",
    raw: exposure === undefined ? undefined : { developedBy: "openreel", settings: { exposure } },
  } as MediaItem,
});
const bitmap = () => ({ width: 10, height: 10, close: vi.fn() }) as unknown as ImageBitmap;

describe("still images during playback", () => {
  it("keeps overlapping high-resolution layers drawable within the same cache budget", async () => {
    const cache = createBitmapCache(0.4);
    cache.setBudget(800);
    const photos = [image("background", 0), image("overlay", 0)];
    const originals = photos.map(() => ({ width: 14, height: 14, close: vi.fn() }) as unknown as ImageBitmap);
    const decode = vi.fn().mockResolvedValueOnce(originals[0]).mockResolvedValueOnce(originals[1]);
    const resize = vi.fn(async () => bitmap());
    vi.stubGlobal("createImageBitmap", resize);
    try {
      const stills = createPlaybackStills(photos, cache, () => true, decode);
      await stills.prime(0);
      expect(cache.size).toBe(2);
      expect(cache.byteLength).toBe(800);
      for (const photo of photos) {
        expect(stills.bitmap(photo)?.width).toBe(10);
        expect(await stills.readyBitmap(photo)).toBe(cache.get(photo.clip.id));
      }
      for (const original of originals) expect(original.close).toHaveBeenCalledOnce();
      expect(decode).toHaveBeenCalledTimes(2);
      expect(resize).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("lets the compositor share an in-flight decode with the next cut", async () => {
    const cache = createBitmapCache(0.4);
    let finish!: (value: ImageBitmap) => void;
    const decode = vi.fn(() => new Promise<ImageBitmap>(resolve => { finish = resolve; }));
    const entry = image("picture", 1);
    const stills = createPlaybackStills([entry], cache, () => true, decode);
    await stills.prime(0);
    stills.at(0.5);
    expect(decode).toHaveBeenCalledOnce();
    stills.at(1);
    expect(stills.bitmap(entry)).toBeUndefined();
    const pending = stills.readyBitmap(entry);
    const result = bitmap();
    finish(result);
    expect(await pending).toBe(result);
    expect(decode).toHaveBeenCalledOnce();
  });

  it("fits an oversized photo to a small preview budget once", async () => {
    const cache = createBitmapCache(0.4);
    cache.setBudget(400);
    const original = { width: 50, height: 50, close: vi.fn() } as unknown as ImageBitmap;
    const preview = bitmap();
    const decode = vi.fn(async () => original);
    const resize = vi.fn(async () => preview);
    vi.stubGlobal("createImageBitmap", resize);
    try {
      const entry = image("large", 0);
      const stills = createPlaybackStills([entry], cache, () => true, decode);
      await stills.prime(0);
      expect(stills.bitmap(entry)).toBe(preview);
      expect(await stills.readyBitmap(entry)).toBe(preview);
      expect(resize).toHaveBeenCalledWith(original, { resizeWidth: 10, resizeHeight: 10, resizeQuality: "high" });
      expect(original.close).toHaveBeenCalledOnce();
      expect(decode).toHaveBeenCalledOnce();
      expect(cache.byteLength).toBe(400);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("starts with the current picture, warms the next once and skips other photos", async () => {
    const cache = createBitmapCache(0.4);
    const photos = Array.from({ length: 1000 }, (_, i) => image(String(i), i * 2));
    const decode = vi.fn(async () => bitmap());
    const stills = createPlaybackStills(photos, cache, () => true, decode);
    await stills.prime(1000);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledWith(photos[500].mediaItem);
    expect(stills.at(1000.5)).toEqual([photos[500]]);
    expect(stills.at(1001)).toEqual([]);
    stills.at(1001.5);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(decode).toHaveBeenLastCalledWith(photos[501].mediaItem);
    await vi.waitFor(() => expect(cache.has("501")).toBe(true));
    expect(stills.at(1002)).toEqual([photos[501]]);
    expect(stills.bitmap(photos[501])).toBe(cache.peek("501"));
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("reserves space to warm a second layer over a large background", async () => {
    const cache = createBitmapCache(0.4);
    cache.setBudget(800);
    const photos = [image("background", 0), image("overlay", 0.5)];
    const decode = vi.fn(async () => ({ width: 14, height: 14, close: vi.fn() }) as unknown as ImageBitmap);
    const resize = vi.fn(async () => bitmap());
    vi.stubGlobal("createImageBitmap", resize);
    try {
      const stills = createPlaybackStills(photos, cache, () => true, decode);
      await stills.prime(0);
      const background = stills.bitmap(photos[0]);
      expect(background?.width).toBe(10);
      stills.at(0);
      await vi.waitFor(() => expect(cache.size).toBe(2));
      stills.at(0.5);
      expect(stills.bitmap(photos[0])).toBe(background);
      expect(stills.bitmap(photos[1])?.width).toBe(10);
      expect(cache.byteLength).toBe(800);
      expect(decode).toHaveBeenCalledTimes(2);
      expect(resize).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("skips an upcoming decode when known dimensions cannot fit beside the visible photo", async () => {
    const cache = createBitmapCache(0.4);
    cache.setBudget(400);
    const photos = [image("current", 0), image("then", 1)];
    photos[1].mediaItem = { ...photos[1].mediaItem, metadata: { width: 10, height: 10 } } as MediaItem;
    const decode = vi.fn(async () => bitmap());
    const stills = createPlaybackStills(photos, cache, () => true, decode);
    await stills.prime(0);
    stills.at(0.5);
    expect(decode).toHaveBeenCalledTimes(1);
    stills.at(1);
    expect(await stills.readyBitmap(photos[1])).toBeDefined();
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("warms both layers of the next cut without starting the whole sequence", async () => {
    const cache = createBitmapCache(0.4);
    const photos = [image("logo", 1), { ...image("banner", 1), trackIndex: 1 }, image("later", 1.5)];
    const decode = vi.fn(async () => bitmap());
    const stills = createPlaybackStills(photos, cache, () => true, decode);
    await stills.prime(0);
    expect(decode).not.toHaveBeenCalled();
    stills.at(0.75);
    await vi.waitFor(() => expect(cache.size).toBe(2));
    expect(cache.has("later")).toBe(false);
    expect(stills.at(1)).toEqual([photos[1], photos[0]]);
    expect(stills.bitmap(photos[0])).toBeDefined();
    expect(stills.bitmap(photos[1])).toBeDefined();
  });

  it("drops a stale result after pause even if playback restarts on the same clip", async () => {
    const cache = createBitmapCache(0.4);
    const photos = [image("active", 2)];
    let active = true;
    const first = bitmap(), second = bitmap();
    let release!: (value: ImageBitmap) => void;
    const waiting = new Promise<ImageBitmap>(resolve => { release = resolve; });
    const start = createPlaybackStills(photos, cache, () => active, () => waiting).prime(2);
    active = false;
    await createPlaybackStills(photos, cache, () => true, async () => second).prime(2);
    release(first);
    await start;
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(cache.peek("active")).toBe(second);
  });

  it("reuses decoded pixels until relink or a RAW source adjustment", async () => {
    const cache = createBitmapCache(0.4);
    const decode = vi.fn(async () => bitmap());
    const source = new Blob(), replacement = new Blob();
    const prime = (blob: Blob, exposure: number) =>
      createPlaybackStills([image("a", 0, blob, exposure)], cache, () => true, decode).prime(0);
    await prime(source, 0);
    const original = cache.peek("a")!;
    await prime(source, 0);
    expect(decode).toHaveBeenCalledTimes(1);
    await prime(source, 1);
    expect(original.close).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(2);
    await prime(replacement, 1);
    expect(decode).toHaveBeenCalledTimes(3);
  });

  it("never trades a visible image for a speculative decode under memory pressure", async () => {
    const cache = createBitmapCache(0.4);
    cache.setBudget(400);
    const first = bitmap(), second = bitmap(), next = bitmap();
    const decode = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValue(next);
    const photos = [image("first", 0), image("second", 1)];
    const stills = createPlaybackStills(photos, cache, () => true, decode);
    await stills.prime(0);
    stills.at(0.1);
    await vi.waitFor(() => expect(second.close).toHaveBeenCalledOnce());
    expect(stills.bitmap(photos[0])).toBe(first);
    expect(cache.has("second")).toBe(false);
    stills.at(1);
    await vi.waitFor(() => expect(stills.bitmap(photos[1])).toBe(next));
    expect(first.close).toHaveBeenCalledOnce();
  });
});
