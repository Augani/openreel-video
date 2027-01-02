import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { createThumbnailVideo } from "./thumbnail-video";
import {
  createMissingMediaItem,
  generateThumbnailFromBlob,
  restoreMediaItem,
} from "./media-recovery";

function mockCreateObjectURL(
  implementation: (blob: Blob) => string = () => "blob:thumbnail",
) {
  const mock = vi.fn(implementation);
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: mock,
  });
  return mock;
}

function mediaItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: "media-1",
    name: "clip.png",
    type: "image",
    fileHandle: null,
    blob: null,
    metadata: {
      duration: 0,
      width: 1920,
      height: 1080,
      frameRate: 0,
      codec: "png",
      sampleRate: 0,
      channels: 0,
      fileSize: 5,
    },
    thumbnailUrl: "blob:stale-thumbnail",
    waveformData: null,
    filmstripThumbnails: [
      { timestamp: 0, url: "blob:stale-filmstrip" },
    ],
    sourceFile: {
      name: "clip.png",
      size: 5,
      lastModified: 123,
    },
    ...overrides,
  };
}

describe("media recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  });

  it("marks a JSON blob placeholder as missing without creating an object URL", async () => {
    const createObjectURL = mockCreateObjectURL();
    const item = mediaItem({
      blob: {} as Blob,
      fileHandle: {} as FileSystemFileHandle,
      waveformData: {} as Float32Array,
    });

    const restored = await restoreMediaItem(item, undefined);

    expect(restored).toMatchObject({
      id: "media-1",
      fileHandle: null,
      blob: null,
      thumbnailUrl: null,
      waveformData: null,
      isPlaceholder: true,
    });
    expect(restored.filmstripThumbnails).toBeUndefined();
    expect(restored.sourceFile).toEqual(item.sourceFile);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("restores an IndexedDB blob instead of the serialized placeholder", async () => {
    const storedBlob = new Blob(["image"], { type: "image/png" });
    const createObjectURL = mockCreateObjectURL(
      () => "blob:restored-thumbnail",
    );
    const item = mediaItem({ blob: {} as Blob, isPlaceholder: true });

    const restored = await restoreMediaItem(item, storedBlob);

    expect(restored.blob).toBe(storedBlob);
    expect(restored.thumbnailUrl).toBe("blob:restored-thumbnail");
    expect(restored.isPlaceholder).toBe(false);
    expect(createObjectURL).toHaveBeenCalledWith(storedBlob);
  });

  it("keeps recovered media usable when thumbnail regeneration fails", async () => {
    const storedBlob = new Blob(["image"], { type: "image/png" });
    mockCreateObjectURL(() => {
      throw new TypeError("thumbnail failure");
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const restored = await restoreMediaItem(mediaItem(), storedBlob);

    expect(restored.blob).toBe(storedBlob);
    expect(restored.thumbnailUrl).toBeNull();
    expect(restored.isPlaceholder).toBe(false);
  });

  it("defers only replaceable video posters and keeps the original media usable", async () => {
    const create = mockCreateObjectURL();
    const video = mediaItem({ type: "video", thumbnailPixelAspect: 2 });
    const blob = new Blob(["source"], { type: "video/mp4" });
    const defer = vi.fn();
    const restored = await restoreMediaItem(video, blob, defer);
    expect(restored.blob).toBe(blob);
    expect(restored.isPlaceholder).toBe(false);
    expect(restored.thumbnailUrl).toBeNull();
    expect(restored.thumbnailPixelAspect).toBeUndefined();
    expect(create).not.toHaveBeenCalled();

    const saved = { ...video, thumbnailUrl: "data:image/jpeg;base64,abc" };
    expect((await restoreMediaItem(saved, blob, defer)).thumbnailUrl).toBe(saved.thumbnailUrl);
    expect((await restoreMediaItem(video, undefined, defer)).isPlaceholder).toBe(true);
    expect((await restoreMediaItem(mediaItem(), blob, defer)).thumbnailUrl).toBe("blob:thumbnail");
    expect((await restoreMediaItem(mediaItem({ type: "audio" }), blob, defer)).thumbnailUrl).toBeNull();
    expect(defer).toHaveBeenCalledOnce();
    expect(defer).toHaveBeenCalledWith(blob);
  });

  it.each(["suspend", "loadedmetadata"])("requests a frame when %s leaves preload idle at metadata", async event => {
    mockCreateObjectURL();
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const elements = vi.spyOn(document, "createElement");
    const controller = new AbortController();
    const result = generateThumbnailFromBlob(new Blob(["video"]), "video", controller.signal);
    const video = elements.mock.results[0].value as HTMLVideoElement;
    // WebKit can suspend before or after it discovers the video dimensions.
    const earlySuspend = event === "loadedmetadata";
    Object.defineProperty(video, "networkState", {
      value: earlySuspend ? video.NETWORK_IDLE : video.NETWORK_LOADING, configurable: true,
    });
    if (!earlySuspend) Object.defineProperty(video, "readyState", { value: video.HAVE_METADATA });
    video.dispatchEvent(new Event(earlySuspend ? "suspend" : "loadedmetadata"));
    expect(video.preload).toBe("metadata");
    if (earlySuspend) Object.defineProperty(video, "readyState", { value: video.HAVE_METADATA });
    else Object.defineProperty(video, "networkState", { value: video.NETWORK_IDLE });
    video.dispatchEvent(new Event(event));
    expect(video.preload).toBe("auto");
    expect(video.currentTime).toBe(0);
    video.dispatchEvent(new Event("loadeddata"));
    expect(video.currentTime).toBe(0.1);
    controller.abort();
    await expect(result).resolves.toBeNull();
    expect(video.onsuspend).toBeNull();
    expect(video.onloadedmetadata).toBeNull();
  });

  it("reuses a buffering hint only for small videos in the same batch", () => {
    const small = new Blob(["clip"]);
    const large = new Blob(["clip"]);
    Object.defineProperty(large, "size", { value: 8 * 1024 * 1024 + 1 });
    const batch = { preloadSmallFiles: false };
    const stallAtMetadata = (video: HTMLVideoElement) => {
      Object.defineProperties(video, {
        readyState: { value: video.HAVE_METADATA },
        networkState: { value: video.NETWORK_IDLE },
      });
      video.dispatchEvent(new Event("suspend"));
      expect(video.preload).toBe("auto");
    };
    stallAtMetadata(createThumbnailVideo(large, batch));
    const first = createThumbnailVideo(small, batch);
    expect(first.preload).toBe("metadata");
    stallAtMetadata(first);
    expect(createThumbnailVideo(small, batch).preload).toBe("auto");
    expect(createThumbnailVideo(large, batch).preload).toBe("metadata");
    expect(createThumbnailVideo(small, { preloadSmallFiles: false }).preload).toBe("metadata");
  });

  it.each([[1, 240], [4 / 3, 180]])("draws recovery posters with pixel aspect %s", async (aspect, height) => {
    mockCreateObjectURL();
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const elements = vi.spyOn(document, "createElement");
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["jpeg"])));
    const result = generateThumbnailFromBlob(new Blob(["test"]), "video", undefined, aspect);
    const video = elements.mock.results[0].value as HTMLVideoElement;
    Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 480 } });
    video.dispatchEvent(new Event("seeked"));
    await expect(result).resolves.toBe("blob:thumbnail");
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 320, height);
  });

  function capturePoster() {
    const create = mockCreateObjectURL(() => "blob:decoder");
    const revoke = vi.fn();
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const elements = vi.spyOn(document, "createElement");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(() => {});
    const controller = new AbortController();
    const file = new Blob(["test"], { type: "video/mp4" });
    const release = vi.fn();
    const result = generateThumbnailFromBlob(file, "video", controller.signal, 1, {
      releaseDecoder: release, buffering: { preloadSmallFiles: false },
    });
    const video = elements.mock.results[0].value as HTMLVideoElement;
    video.dispatchEvent(new Event("seeked"));
    expect(encode).toHaveBeenCalledOnce();
    return { create, revoke, release, result, file, video, controller, finish: encode.mock.calls[0][0] };
  }

  it.each(["abort", "timeout"])("releases the decoder before encoding and ignores a late JPEG after %s", async end => {
    vi.useFakeTimers();
    const { create, revoke, release, result, file, video, controller, finish } = capturePoster();
    expect(release).toHaveBeenCalledOnce();
    expect(video.hasAttribute("src")).toBe(false);
    if (end === "abort") controller.abort();
    else await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toBeNull();
    controller.abort();
    expect(release).toHaveBeenCalledOnce();
    expect(video.onseeked).toBeNull();
    expect(revoke).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:decoder");
    finish(new Blob(["late JPEG"]));
    await expect(generateThumbnailFromBlob(file, "video", controller.signal)).resolves.toBeNull();
    expect(create).toHaveBeenCalledOnce();
  });

  it("settles a failed JPEG URL even after the video has been released", async () => {
    const { create, release, result, finish } = capturePoster();
    create.mockImplementationOnce(() => { throw new Error("Cannot allocate a URL"); });
    finish(new Blob(["jpeg"]));
    await expect(result).resolves.toBeNull();
    expect(release).toHaveBeenCalledOnce();
  });

  it("rejects non-Blob input at the thumbnail boundary", async () => {
    const createObjectURL = mockCreateObjectURL();

    await expect(
      generateThumbnailFromBlob({} as Blob, "image"),
    ).resolves.toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("creates a relinkable placeholder while preserving source hints", () => {
    const item = mediaItem();

    expect(createMissingMediaItem(item)).toMatchObject({
      id: item.id,
      blob: null,
      isPlaceholder: true,
      sourceFile: item.sourceFile,
    });
  });
});
