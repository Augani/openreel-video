import { describe, expect, it, vi } from "vitest";
import type { MediaItem, NativeProxyPreview, Project } from "@openreel/core";
import { PreviewProxyCache, computeProxyCacheBytes, computeProxyConcurrency } from "./preview-proxy-cache";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const media = (id = "video", blob = new Blob(["original"], { type: "video/mp4" })): MediaItem => ({
  id, name: `${id}.mp4`, type: "video", blob, fileHandle: null, thumbnailUrl: null, waveformData: null,
  metadata: { width: 1920, height: 1080, duration: 10, frameRate: 30, codec: "avc", sampleRate: 48000, channels: 2, fileSize: blob.size },
});
const project = (items: MediaItem[], id = "project"): Project => ({ id, mediaLibrary: { items } }) as Project;
const ready = async (cache: PreviewProxyCache, id: string) => vi.waitFor(() => expect(cache.store.getState().entries[id]?.status).toBe("ready"));

describe("session preview proxies", () => {
  it("holds immutable snapshots only for the active job, outside playback and export", async () => {
    const item = media();
    const result = deferred<Blob>();
    const streams: NativeProxyPreview[] = [];
    const cache = new PreviewProxyCache({
      loadOriginal: async () => item.blob!,
      getConcurrency: () => 2,
      generate: (_file, _preset, _progress, _signal, preview) => {
        streams.push(preview!);
        return result.promise;
      },
    });
    cache.syncProject(project([item]));
    const pending = () => cache.pendingVideo("project", item.id, item.blob!);
    cache.request(item, "medium");
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    const state = cache.store.getState();
    const push = streams[0].onFragment!;
    push(new ArrayBuffer(44));
    const first = pending()!;
    push(new ArrayBuffer(12));
    expect(first.current()).toBe(true);
    expect(first.blob.size).toBe(44);
    expect(pending()?.blob.size).toBe(56);
    expect(pending()?.blob.type).toBe("video/mp4");
    expect(cache.pendingVideo("other", item.id, item.blob!)).toBeUndefined();
    expect(cache.pendingVideo("project", item.id, new Blob())).toBeUndefined();
    expect(cache.resolve("project", item)).toBe(item);
    expect(cache.resolve("project", item, "export")).toBe(item);
    expect(cache.store.getState()).toBe(state);
    cache.setProxiesOn(false);
    expect(first.current()).toBe(false);
    expect(pending()).toBeUndefined();
    cache.setProxiesOn(true);
    push(new ArrayBuffer(0));
    expect(first.current()).toBe(false);
    expect(pending()).toBeUndefined();
    cache.request(item, "medium");
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    push(new ArrayBuffer(34));
    expect(pending()).toBeUndefined();
    streams[1].onFragment!(new ArrayBuffer(45));
    const second = pending()!;
    expect(second.blob.size).toBe(45);
    result.resolve(new Blob(["proxy"]));
    await ready(cache, item.id);
    expect(second.current()).toBe(false);
    expect(pending()).toBeUndefined();
    streams[1].onFragment!(new ArrayBuffer(70));
    expect(pending()).toBeUndefined();
  });

  it("forgets a partial video on relink and on closing the project", async () => {
    const item = media();
    const result = deferred<Blob>();
    const streams: NativeProxyPreview[] = [];
    const cache = new PreviewProxyCache({
      loadOriginal: async (_projectId, source) => source.blob!,
      getConcurrency: () => 2,
      generate: (_file, _preset, _progress, _signal, preview) => {
        streams.push(preview!);
        return result.promise;
      },
    });
    let i = 0;
    for (const source of [item, media()]) {
      cache.syncProject(project([source]));
      cache.request(source, "medium");
      await vi.waitFor(() => expect(streams).toHaveLength(i + 1));
      const push = streams[i++].onFragment!;
      push(new ArrayBuffer(40));
      const snapshot = cache.pendingVideo("project", source.id, source.blob!)!;
      expect(snapshot.current()).toBe(true);
      cache.syncProject(source === item ? project([media()]) : null);
      push(new ArrayBuffer(40));
      expect(snapshot.current()).toBe(false);
      expect(cache.pendingVideo("project", source.id, source.blob!)).toBeUndefined();
    }
    result.resolve(new Blob(["proxy"]));
  });
  it("serves only nearby samples while their own proxy is being built, without changing export or media state", async () => {
    const item = media();
    const result = deferred<Blob>();
    let frames: NativeProxyPreview | undefined;
    const cache = new PreviewProxyCache({
      loadOriginal: async () => item.blob!,
      generate: (_file, _preset, _progress, _signal, preview) => {
        frames = preview;
        return result.promise;
      },
    });
    cache.syncProject(project([item]));
    cache.request(item, "medium");
    await vi.waitFor(() => expect(frames?.duration).toBe(10));
    const at = (time: number) => cache.pendingAnchor("project", item.id, item.blob!, time, 1);
    const previous = cache.store.getState();
    frames!.onFrame(1, new ArrayBuffer(10));
    frames!.onFrame(2, new ArrayBuffer(12));
    frames!.onFrame(6, new ArrayBuffer(3 * 1024 * 1024));
    expect(at(1.5)?.size).toBe(10);
    expect(at(2.2)?.type).toBe("image/jpeg");
    expect(at(3.1)).toBeUndefined();
    expect(at(6)).toBeUndefined();
    expect(cache.pendingAnchor("project", item.id, new Blob(), 1, 1)).toBeUndefined();
    expect(cache.pendingAnchor("elsewhere", item.id, item.blob!, 1, 1)).toBeUndefined();
    expect(cache.resolve("project", item, "export")).toBe(item);
    expect(cache.store.getState()).toBe(previous);
    cache.setProxiesOn(false);
    expect(at(1)).toBeUndefined();
    cache.setProxiesOn(true);
    expect(at(1)?.size).toBe(10);
    result.resolve(new Blob(["proxy"]));
    await ready(cache, item.id);
    frames!.onFrame(1, new ArrayBuffer(16));
    expect(at(1)).toBeUndefined();
    expect(cache.resolve("project", item, "export")).toBe(item);
  });

  it("drops late preview images from a canceled job with a reused media id", async () => {
    const item = media();
    const result = deferred<Blob>();
    const previews: NativeProxyPreview[] = [];
    const cache = new PreviewProxyCache({
      loadOriginal: async () => item.blob!,
      getConcurrency: () => 2,
      generate: (_file, _preset, _progress, _signal, preview) => {
        previews.push(preview!);
        return result.promise;
      },
    });
    cache.syncProject(project([item]));
    cache.request(item, "low");
    await vi.waitFor(() => expect(previews).toHaveLength(1));
    previews[0].onFrame(1, new ArrayBuffer(8));
    cache.request(item, "high");
    await vi.waitFor(() => expect(previews).toHaveLength(2));
    const pending = () => cache.pendingAnchor("project", item.id, item.blob!, 1, 1);
    previews[0].onFrame(1, new ArrayBuffer(8));
    expect(pending()).toBeUndefined();
    previews[1].onFrame(1, new ArrayBuffer(16));
    expect(pending()?.size).toBe(16);
    cache.syncProject(null);
    expect(pending()).toBeUndefined();
    result.resolve(new Blob());
  });

  it("only defers duplicate work while a proxy for this exact source is in progress", async () => {
    const item = media();
    const result = deferred<Blob>();
    const cache = new PreviewProxyCache({ loadOriginal: async () => item.blob!, generate: () => result.promise });
    cache.syncProject(project([item]));
    const blocked = () => cache.isPreparing("project", item.id, item.blob!);
    expect(blocked()).toBe(false);
    cache.request(item, "medium");
    expect(blocked()).toBe(true);
    expect(cache.isPreparing("other", item.id, item.blob!)).toBe(false);
    expect(cache.isPreparing("project", item.id, new Blob())).toBe(false);
    cache.setProxiesOn(false);
    expect(blocked()).toBe(false);
    cache.setProxiesOn(true);
    expect(blocked()).toBe(true);
    result.resolve(new Blob(["ready"]));
    await ready(cache, item.id);
    expect(blocked()).toBe(false);
  });

  it("changes only the preview source; export, audio originals and project media retain the original Blob", async () => {
    const item = media();
    const originalProject = project([item]);
    const proxy = new Blob(["smaller"]);
    const cache = new PreviewProxyCache({ loadOriginal: async () => item.blob!, generate: async () => proxy, inspect: async () => ({ width: 1280, height: 720 }) });
    cache.syncProject(originalProject);
    cache.request(item, "medium");
    await ready(cache, item.id);
    expect(cache.resolve(originalProject.id, item).blob).toBe(proxy);
    expect(cache.resolve(originalProject.id, item, "export")).toBe(item);
    expect(originalProject.mediaLibrary.items[0].blob).toBe(item.blob);
    expect(cache.store.getState().entries[item.id]).toMatchObject({ width: 1280, height: 720 });
    cache.setEnabled(item.id, false);
    expect(cache.resolve(originalProject.id, item)).toBe(item);
    cache.setEnabled(item.id, true);
    cache.failPlayback(item.id, proxy);
    expect(cache.resolve(originalProject.id, item)).toBe(item);
    expect(cache.store.getState().entries[item.id]?.error).toContain("Using the original");
  });

  it("ignores late progress/completion after project switch, including a reused media id", async () => {
    const item = media();
    const encoded = deferred<Blob>();
    const generate = vi.fn((_file, _preset, _progress, _signal) => encoded.promise);
    const cache = new PreviewProxyCache({ loadOriginal: async () => item.blob!, generate });
    cache.syncProject(project([item]));
    cache.request(item, "low");
    await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
    const signal = generate.mock.calls[0][3] as AbortSignal;
    cache.syncProject(project([item], "different-project"));
    expect(signal.aborted).toBe(true);
    generate.mock.calls[0][2](0.8);
    encoded.resolve(new Blob(["late"]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cache.store.getState().entries).toEqual({});
    expect(cache.resolve("different-project", item)).toBe(item);
  });

  it("rejects relinked sources and serializes replacement generation without stale failure overriding it", async () => {
    const old = media();
    const replacement = media(old.id, new Blob(["replacement"]));
    const stale = deferred<Blob>();
    const newProxy = new Blob(["new-proxy"]);
    const generate = vi.fn().mockImplementationOnce(() => stale.promise).mockResolvedValue(newProxy);
    const cache = new PreviewProxyCache({ loadOriginal: async (_id, item) => item.blob!, generate });
    cache.syncProject(project([old]));
    cache.request(old, "low");
    await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
    cache.syncProject(project([replacement]));
    cache.request(replacement, "high");
    expect(cache.store.getState().entries[old.id]?.status).toBe("queued");
    stale.resolve(new Blob(["old-proxy"]));
    await ready(cache, old.id);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(cache.resolve("project", replacement).blob).toBe(newProxy);
    expect(cache.resolve("project", old)).toBe(old);
    cache.failPlayback(old.id, new Blob(["old-proxy"]));
    expect(cache.resolve("project", replacement).blob).toBe(newProxy);
  });

  it("cancels queued/active jobs, does not invalidate decoding on progress, and clears on project close", async () => {
    const a = media("a"), b = media("b");
    const encoded = deferred<Blob>();
    const generate = vi.fn((_file, _preset, _progress, _signal) => encoded.promise);
    const cache = new PreviewProxyCache({ loadOriginal: async (_id, item) => item.blob!, generate });
    cache.syncProject(project([a, b]));
    cache.request(a, "low");
    cache.request(b, "low");
    await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
    const revision = cache.store.getState().revision;
    generate.mock.calls[0][2](0.45);
    expect(cache.store.getState().revision).toBe(revision);
    cache.remove(b.id);
    cache.remove(a.id);
    expect((generate.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    encoded.resolve(new Blob(["cancelled"]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(generate).toHaveBeenCalledOnce();
    expect(cache.store.getState().entries).toEqual({});
    cache.syncProject(null);
    expect(cache.store.getState().projectId).toBeNull();
  });

  it("evicts oldest previews within the byte budget and cleans removed assets", async () => {
    const a = media("a"), b = media("b");
    const cache = new PreviewProxyCache({ maxBytes: 10, loadOriginal: async (_id, item) => item.blob!, generate: async () => new Blob(["123456"]) });
    cache.syncProject(project([a, b]));
    cache.request(a, "low");
    await ready(cache, a.id);
    cache.request(b, "low");
    await ready(cache, b.id);
    expect(cache.store.getState().entries[a.id]).toBeUndefined();
    expect(cache.resolve("project", a)).toBe(a);
    cache.syncProject(project([a]));
    expect(cache.store.getState().entries).toEqual({});
  });

  it("guards a deferred original-file read and a deferred metadata inspection against cancellation", async () => {
    const item = media();
    const original = deferred<Blob>();
    const inspected = deferred<{ width: number; height: number }>();
    const generate = vi.fn().mockResolvedValue(new Blob(["proxy"]));
    const inspect = vi.fn(() => inspected.promise);
    const cache = new PreviewProxyCache({ loadOriginal: () => original.promise, generate, inspect });
    cache.syncProject(project([item]));
    cache.request(item, "medium");
    cache.remove(item.id);
    original.resolve(item.blob!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(generate).not.toHaveBeenCalled();
    cache.request(item, "medium");
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledOnce());
    cache.syncProject(null);
    inspected.resolve({ width: 1280, height: 720 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cache.store.getState().entries).toEqual({});
  });
});

describe("proxy cache sizing and scheduling", () => {
  it("scales the cap with RAM on desktop only and clamps it", () => {
    const GB = 1024 ** 3;
    expect(computeProxyCacheBytes(32 * GB, false)).toBe(256 * 1024 * 1024);
    expect(computeProxyCacheBytes(16 * GB, true)).toBe(Math.floor(0.8 * GB));
    expect(computeProxyCacheBytes(null, true)).toBe(256 * 1024 * 1024);
  });

  it("scales concurrency from cores, 1 to 3, and stays serial on web", () => {
    expect(computeProxyConcurrency(16, false)).toBe(1);
    expect(computeProxyConcurrency(8, true)).toBe(2);
  });

  it("runs jobs in parallel up to the limit and holds the queue while paused", async () => {
    const items = [media("a"), media("b"), media("c")];
    let paused = true;
    let inFlight = 0;
    let peak = 0;
    const cache = new PreviewProxyCache({
      loadOriginal: async (_p, item) => item.blob!,
      generate: async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 10)); inFlight--; return new Blob(["p"]); },
      getConcurrency: () => 2,
      isPaused: () => paused,
    });
    cache.syncProject(project(items));
    for (const item of items) cache.request(item, "medium");
    await new Promise((r) => setTimeout(r, 30));
    expect(items.every((item) => cache.store.getState().entries[item.id].status === "queued")).toBe(true);
    paused = false;
    cache.resume();
    for (const item of items) await ready(cache, item.id);
    expect(peak).toBe(2);
  });
});

describe("Toggle Proxies and persisted proxies", () => {
  it("the global switch changes the decoded source, hydrated entries survive eviction and decodes are logged", async () => {
    const item = media();
    const p = project([item]);
    const proxy = new Blob(["stored-proxy"]);
    const cache = new PreviewProxyCache({ loadOriginal: async () => item.blob!, generate: async () => new Blob(["x"]) });
    cache.syncProject(p);
    cache.hydrate(item, proxy, { width: 960, height: 540 });
    expect(cache.resolve(p.id, item).blob).toBe(proxy);
    const revision = cache.store.getState().revision;
    cache.setProxiesOn(false);
    expect(cache.store.getState().revision).toBe(revision + 1);
    expect(cache.resolve(p.id, item)).toBe(item);
    cache.noteDecode(item.id, item.blob);
    expect(cache.decodes[item.id]).toMatchObject({ source: "original", originalCount: 1, proxyCount: 0 });
    cache.setProxiesOn(true);
    cache.noteDecode(item.id, proxy);
    expect(cache.decodes[item.id]).toMatchObject({ source: "proxy", proxyCount: 1 });
    expect(cache.resolve(p.id, item, "export")).toBe(item);
    expect(cache.store.getState().entries[item.id]?.persisted).toBe(true);
  });
});


describe("large proxy libraries", () => {
  it("checks a replacement library in one pass and removes stale sources in one update", () => {
    const cache = new PreviewProxyCache({ loadOriginal: vi.fn(), generate: vi.fn() });
    const items = Array.from({ length: 400 }, (_, i) => media(String(i)));
    cache.syncProject(project(items));
    const blob = new Blob(["proxy"]);
    for (const item of items) cache.hydrate(item, blob, { width: 960, height: 540 });
    const notify = vi.fn();
    cache.store.subscribe(notify);
    const next = items.slice(100);
    next[0] = media("100"); // same ID, different original
    let reads = 0;
    const observed = next.map(item => ({ ...item, get id() { reads++; return item.id; } }));
    cache.syncProject(project(observed));
    expect(reads).toBeLessThanOrEqual(next.length * 3);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(Object.keys(cache.store.getState().entries)).toHaveLength(299);
    expect(cache.resolve("project", next[0])).toBe(next[0]);
    expect(cache.resolve("project", next[1]).blob).toBe(blob);
    expect(cache.resolve("project", next[1], "export")).toBe(next[1]);
    cache.syncProject(project(observed));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("cancels removed jobs without dropping unrelated ones", async () => {
    const generate = vi.fn(async () => new Blob(["preview"]));
    let paused = true;
    const cache = new PreviewProxyCache({
      loadOriginal: async (_, item) => item.blob!, generate, isPaused: () => paused,
    });
    const items = Array.from({ length: 48 }, (_, i) => media(String(i)));
    cache.syncProject(project(items));
    for (const item of items) cache.request(item, "high");
    const last = items[47];
    cache.syncProject(project([last]));
    paused = false;
    cache.resume();
    await ready(cache, last.id);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(Object.keys(cache.store.getState().entries)).toEqual([last.id]);
  });
});
