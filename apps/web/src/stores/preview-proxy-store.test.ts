import "../test/install-local-storage-mock";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaImportService, getMediaEngine, type MediaItem, type NativeProxyPreview } from "@openreel/core";
import * as fragments from "../services/proxy-fragments";
import { createEmptyProject } from "./project/project-helpers";
import { useProjectStore } from "./project-store";
import { previewProxyCache } from "./preview-proxy-store";

afterEach(() => {
  useProjectStore.setState({ hasOpenProject: false, project: createEmptyProject("Reset") });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("project/export proxy isolation", () => {
  it.each([
    { capability: true, preset: "medium", supported: true, probe: true, stream: true },
    { capability: false, preset: "medium", supported: true, probe: false, stream: false },
    { capability: true, preset: "medium", supported: false, probe: true, stream: false },
    { capability: true, preset: "low", supported: true, probe: false, stream: false },
  ] as const)("keeps early video out of export with desktop settings %j", async test => {
    const original = new File(["source"], "Video.mp4", { type: "video/mp4" });
    const item: MediaItem = {
      id: "camera", name: original.name, type: "video", blob: original, fileHandle: null, waveformData: null, thumbnailUrl: null,
      metadata: { width: 3840, height: 2160, duration: 4, frameRate: 30, codec: "avc", sampleRate: 48000, channels: 2, fileSize: original.size },
    };
    const project = createEmptyProject("In progress");
    const probe = vi.spyOn(fragments, "supportsProxyFragments").mockResolvedValue(test.supported);
    vi.spyOn(getMediaEngine(), "extractMetadata").mockResolvedValue({
      ...item.metadata, hasVideo: true, hasAudio: true, canDecode: true, canDecodeVideo: true,
      rotation: 0, mimeType: "video/mp4", width: 1280, height: 720,
    });
    const fromProject = () => useProjectStore.getState().getFullProject().mediaLibrary.items[0].blob;
    const pending = () => previewProxyCache.pendingVideo(project.id, item.id, original);
    let snapshot: ReturnType<typeof pending>;
    let exportSource: ReturnType<typeof fromProject> | undefined;
    const generateProxy = vi.fn(async (_args: unknown, preview?: NativeProxyPreview) => {
      preview?.onFragment?.(new ArrayBuffer(32));
      snapshot = pending();
      exportSource = fromProject();
      return { outPath: "/temp/ready.mp4" };
    });
    vi.stubGlobal("openreel", {
      platform: "desktop",
      fs: { pathForFile: () => "/camera/Video.mp4", readFileBytes: async () => new ArrayBuffer(64), releaseTemp: async () => true },
      media: { proxyFragments: test.capability, generateProxy },
    });
    useProjectStore.setState({ hasOpenProject: true, project: { ...project, mediaLibrary: { ...project.mediaLibrary, items: [item] } } });
    previewProxyCache.request(item, test.preset);
    await vi.waitFor(() => expect(previewProxyCache.store.getState().entries[item.id]?.status).toBe("ready"));
    expect(probe).toHaveBeenCalledTimes(test.probe ? 1 : 0);
    expect(generateProxy).toHaveBeenCalledOnce();
    expect(generateProxy.mock.calls[0][1]?.onFrame).toBeTypeOf("function");
    expect(snapshot?.blob.size).toBe(test.stream ? 32 : undefined);
    if (snapshot) expect(snapshot.current()).toBe(false);
    expect(pending()).toBeUndefined();
    expect(exportSource).toBe(original);
    expect(fromProject()).toBe(original);
  });

  it("passes original library blobs through getFullProject for export and clears session proxies on relink/close", async () => {
    const original = new Blob(["original-source"]);
    const proxy = new Blob(["proxy"]);
    const item: MediaItem = {
      id: "source", name: "Source.mp4", type: "video", blob: original, fileHandle: null, waveformData: null, thumbnailUrl: null,
      metadata: { width: 1920, height: 1080, duration: 2, frameRate: 30, codec: "avc", sampleRate: 48000, channels: 2, fileSize: original.size },
    };
    const project = createEmptyProject("Proxy export");
    const loaded = { ...project, mediaLibrary: { ...project.mediaLibrary, items: [item] } };
    vi.spyOn(MediaImportService.prototype, "initialize").mockResolvedValue();
    vi.spyOn(MediaImportService.prototype, "generateProxyWithPreset").mockResolvedValue(proxy);
    vi.spyOn(getMediaEngine(), "extractMetadata").mockResolvedValue({ ...item.metadata, hasVideo: true, hasAudio: true, canDecode: true, canDecodeVideo: true, rotation: 0, mimeType: "video/mp4", width: 1280, height: 720 });
    useProjectStore.setState({ hasOpenProject: true, project: loaded });
    previewProxyCache.request(item, "medium");
    await vi.waitFor(() => expect(previewProxyCache.store.getState().entries[item.id]?.status).toBe("ready"));
    expect(previewProxyCache.resolve(loaded.id, useProjectStore.getState().getMediaItem(item.id)!).blob).toBe(proxy);
    expect(useProjectStore.getState().getFullProject().mediaLibrary.items[0].blob).toBe(original);
    expect(useProjectStore.getState().getMediaItem(item.id)?.blob).toBe(original);
    // This is the same path as double-clicking a library thumbnail. Both the
    // new track and its clip must retain the existing proxy/source identity.
    const added = await useProjectStore.getState().addClipToNewTrack(item.id, 0);
    expect(added.success).toBe(true);
    expect(previewProxyCache.store.getState().entries[item.id]?.status).toBe("ready");
    expect(previewProxyCache.resolve(loaded.id, useProjectStore.getState().getMediaItem(item.id)!).blob).toBe(proxy);
    expect(useProjectStore.getState().getFullProject().mediaLibrary.items[0].blob).toBe(original);
    const track = useProjectStore.getState().project.timeline.tracks.find((track) => track.clips.length > 0)!;
    const duplicated = await useProjectStore.getState().duplicateTrack(track.id);
    expect(duplicated.success).toBe(true);
    const placed = await useProjectStore.getState().placeMediaClip(item.id, track.id, 2);
    expect(placed.success).toBe(true);
    const duplicate = await useProjectStore.getState().duplicateClip(track.clips[0].id);
    expect(duplicate.success).toBe(true);
    await useProjectStore.getState().undo();
    await useProjectStore.getState().redo();
    expect(previewProxyCache.resolve(loaded.id, useProjectStore.getState().getMediaItem(item.id)!).blob).toBe(proxy);
    // Identical names/metadata do not make a relinked Blob the same source.
    const replacement = { ...item, blob: new Blob(["relinked"]) };
    useProjectStore.setState({ project: { ...loaded, mediaLibrary: { ...loaded.mediaLibrary, items: [replacement] } } });
    expect(previewProxyCache.store.getState().entries[item.id]).toBeUndefined();
    expect(previewProxyCache.resolve(loaded.id, replacement)).toBe(replacement);
    useProjectStore.setState({ hasOpenProject: false });
    expect(previewProxyCache.store.getState().projectId).toBeNull();
  });
});
