import { findMediaItem } from "./media-lookup";
import { createStore } from "zustand/vanilla";
import type { MediaItem, NativeProxyPreview, Project } from "@openreel/core";

export type PreviewProxyPreset = "low" | "medium" | "high";
export interface PreviewProxyEntry {
  source: MediaItem;
  preset: PreviewProxyPreset;
  status: "queued" | "encoding" | "ready" | "error";
  progress: number;
  enabled: boolean;
  /** Bytes live in the project's persistent store (never evicted by the memory cap). */
  persisted?: boolean;
  blob?: Blob;
  width?: number;
  height?: number;
  duration?: number;
  frameRate?: number;
  codec?: string;
  error?: string;
  createdAt: number;
}
export interface PreviewProxyState {
  projectId: string | null;
  entries: Record<string, PreviewProxyEntry>;
  /** Global Toggle Proxies switch. Off = preview/scrub/playback decode the full-resolution media. */
  proxiesOn: boolean;
  /** Changes only when the visual source changes, never on progress updates. */
  revision: number;
}
interface ProxyDependencies {
  loadOriginal: (projectId: string, item: MediaItem) => Promise<Blob>;
  generate: (file: File, preset: PreviewProxyPreset, onProgress: (value: number) => void, signal: AbortSignal, preview?: NativeProxyPreview) => Promise<Blob>;
  inspect?: (blob: Blob) => Promise<{ width: number; height: number; duration?: number; frameRate?: number; codec?: string }>;
  maxBytes?: number;
  /** Resolved lazily at the first size check (desktop scales it with RAM). */
  getMaxBytes?: () => Promise<number> | number;
  /** Concurrent encode jobs. Defaults to 1. */
  getConcurrency?: () => number;
  /** While true no new job starts; running jobs finish. Call `resume()` when it clears. */
  isPaused?: () => boolean;
}
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

/** Desktop proxy cache cap: ~5% of RAM, between 512 MB and 2 GB. Web keeps 256 MB. */
export function computeProxyCacheBytes(totalMemoryBytes: number | null, desktop: boolean): number {
  if (!desktop || !totalMemoryBytes || totalMemoryBytes <= 0) return DEFAULT_MAX_BYTES;
  return Math.floor(Math.min(2048 * 1024 * 1024, Math.max(512 * 1024 * 1024, totalMemoryBytes * 0.05)));
}

/**
 * Native proxy jobs run in parallel on desktop: one per 4 logical cores, 1 to 2.
 * Each reads the full source, so more than two at once only thrashes disk and CPU.
 */
export function computeProxyConcurrency(logicalCores: number, desktop: boolean): number {
  if (!desktop) return 1;
  return Math.max(1, Math.min(2, Math.floor(logicalCores / 4)));
}
// One File wrapper per original Blob, so the native bridge sees a stable identity across jobs and
// reuses its temp copy instead of re-copying the source every time.
const namedFiles = new WeakMap<Blob, File>();
function toNamedFile(original: Blob, name: string): File {
  if (original instanceof File && original.name === name) return original;
  let file = namedFiles.get(original);
  if (!file || file.name !== name) {
    file = new File([original], name, { type: original.type });
    namedFiles.set(original, file);
  }
  return file;
}
export const sameProxySource = (a: MediaItem, b: MediaItem) =>
  a.blob === b.blob && a.fileHandle === b.fileHandle && a.originalUrl === b.originalUrl && !b.isPlaceholder;

/** Preview-only, bounded memory cache. Originals never leave the project library. */
export class PreviewProxyCache {
  readonly store = createStore<PreviewProxyState>(() => ({ projectId: null, entries: {}, proxiesOn: true, revision: 0 }));
  private project: Project | null = null;
  private jobs = new Map<string, AbortController>();
  // Transient JPEGs never enter project state, playback, export or the exact-frame cache.
  private anchors = new WeakMap<AbortController, Map<number, Blob>>();
  private fragments = new WeakMap<AbortController, { blob: Blob; count: number }>();
  private queue: Array<{ id: string; controller: AbortController }> = [];
  private active = 0;
  constructor(private dependencies: ProxyDependencies) {}

  syncProject(project: Project | null): void {
    this.project = project;
    const state = this.store.getState();
    if (state.projectId !== (project?.id ?? null)) {
      for (const controller of this.jobs.values()) controller.abort();
      this.anchors = new WeakMap();
      this.fragments = new WeakMap();
      this.jobs.clear();
      this.queue = [];
      this.store.setState({ projectId: project?.id ?? null, entries: {}, revision: state.revision + 1 });
      for (const key of Object.keys(this.decodes)) delete this.decodes[key];
      return;
    }
    if (!project) return;
    const stale: string[] = [];
    for (const [id, entry] of Object.entries(state.entries)) {
      const item = findMediaItem(project.mediaLibrary.items, id);
      if (!item || !sameProxySource(entry.source, item)) stale.push(id);
    }
    if (stale.length) this.removeBatch(stale);
  }

  request(item: MediaItem, preset: PreviewProxyPreset): void {
    if (!this.project || item.type !== "video" || item.isPlaceholder || item.isPending) return;
    const current = findMediaItem(this.project.mediaLibrary.items, item.id);
    if (!current || !sameProxySource(item, current)) return;
    this.remove(item.id);
    const controller = new AbortController();
    this.jobs.set(item.id, controller);
    this.patch(item.id, { source: item, preset, status: "queued", progress: 0, enabled: true, createdAt: Date.now() });
    this.queue.push({ id: item.id, controller });
    void this.drain();
  }

  remove(id: string): void {
    if (!this.jobs.has(id) && !this.store.getState().entries[id]) return;
    this.removeBatch([id]);
  }

  // A bulk relink or removal should invalidate the Program monitor once.
  private removeBatch(ids: string[]): void {
    const removed = new Set(ids);
    for (const id of removed) {
      const job = this.jobs.get(id);
      if (job) {
        this.anchors.delete(job);
        this.fragments.delete(job);
        job.abort();
      }
      this.jobs.delete(id);
    }
    this.queue = this.queue.filter(job => !removed.has(job.id));
    const state = this.store.getState();
    const entries = { ...state.entries };
    for (const id of removed) delete entries[id];
    this.store.setState({ entries, revision: state.revision + 1 });
  }

  /** Toggle Proxies: every ready proxy is used for preview (on) or none is (off). */
  setProxiesOn(on: boolean): void {
    const state = this.store.getState();
    if (state.proxiesOn === on) return;
    this.store.setState({ proxiesOn: on, revision: state.revision + 1 });
  }

  /** A second decoder for the same full-resolution source would compete with this job. */
  isPreparing(projectId: string, mediaId: string, original: Blob): boolean {
    const state = this.store.getState();
    const entry = state.entries[mediaId];
    return state.projectId === projectId && state.proxiesOn && !!entry?.enabled &&
      entry.source.blob === original && (entry.status === "queued" || entry.status === "encoding");
  }

  /** The active encoder may already have passed the requested point. */
  pendingVideo(projectId: string, mediaId: string, original: Blob): { blob: Blob; current: () => boolean } | undefined {
    if (!this.isPreparing(projectId, mediaId, original)) return;
    const job = this.jobs.get(mediaId);
    const parts = job && this.fragments.get(job);
    if (!job || !parts) return;
    return {
      blob: parts.blob,
      current: () => this.fragments.get(job) === parts && this.isPreparing(projectId, mediaId, original),
    };
  }

  pendingAnchor(projectId: string, mediaId: string, original: Blob, time: number, maxDistance: number): Blob | undefined {
    if (!this.isPreparing(projectId, mediaId, original)) return;
    const job = this.jobs.get(mediaId);
    const samples = job && this.anchors.get(job);
    if (!samples) return;
    let best: Blob | undefined;
    for (const [at, frame] of samples) {
      const distance = Math.abs(time - at);
      if (distance > maxDistance || (best && distance === maxDistance)) continue;
      best = frame;
      maxDistance = distance;
    }
    return best;
  }

  /** Registers proxy bytes loaded from the project's persistent store as a ready entry. */
  hydrate(item: MediaItem, blob: Blob, info: { width: number; height: number; preset?: PreviewProxyPreset }): void {
    if (!this.project || item.isPlaceholder) return;
    this.patch(item.id, {
      source: item,
      preset: info.preset ?? "medium",
      status: "ready",
      progress: 1,
      enabled: true,
      persisted: true,
      blob,
      width: info.width,
      height: info.height,
      createdAt: Date.now(),
    }, true);
  }

  /** The entry's bytes are now stored with the project; the memory cap no longer evicts it. */
  markPersisted(id: string, blob: Blob): void {
    const entry = this.store.getState().entries[id];
    if (entry?.blob === blob && !entry.persisted) this.patch(id, { ...entry, persisted: true });
  }

  /** What the preview decoder was last given for a media id (proxy vs original), for diagnostics and tests. */
  readonly decodes: Record<string, { source: "proxy" | "original"; count: number; proxyCount: number; originalCount: number }> = {};
  noteDecode(mediaId: string, blob: Blob | null | undefined, partial = false): void {
    if (!blob) return;
    const entry = this.store.getState().entries[mediaId];
    const source = partial || entry?.blob === blob ? "proxy" : "original";
    const prior = this.decodes[mediaId] ?? { source, count: 0, proxyCount: 0, originalCount: 0 };
    this.decodes[mediaId] = {
      source,
      count: prior.count + 1,
      proxyCount: prior.proxyCount + (source === "proxy" ? 1 : 0),
      originalCount: prior.originalCount + (source === "original" ? 1 : 0),
    };
  }

  setEnabled(id: string, enabled: boolean): void {
    const entry = this.store.getState().entries[id];
    if (entry?.status === "ready" && entry.enabled !== enabled) this.patch(id, { ...entry, enabled }, true);
  }

  failPlayback(id: string, blob: Blob): void {
    const entry = this.store.getState().entries[id];
    // A late decoder failure cannot disable a replacement proxy.
    if (entry?.blob !== blob || !entry.enabled) return;
    this.patch(id, { ...entry, blob: undefined, enabled: false, status: "error", error: "Preview could not play this proxy. Using the original." }, true);
  }

  resolve(projectId: string, item: MediaItem, purpose: "preview" | "export" = "preview"): MediaItem {
    if (purpose === "export") return item;
    const state = this.store.getState();
    const entry = state.projectId === projectId ? state.entries[item.id] : undefined;
    return state.proxiesOn && entry?.status === "ready" && entry.enabled && entry.blob && sameProxySource(entry.source, item)
      ? { ...item, blob: entry.blob }
      : item;
  }

  private patch(id: string, entry: PreviewProxyEntry, visualChange = false): void {
    const state = this.store.getState();
    this.store.setState({ entries: { ...state.entries, [id]: entry }, revision: state.revision + Number(visualChange) });
  }

  /** Restarts the queue after `isPaused` clears. */
  resume(): void {
    void this.drain();
  }

  private async drain(): Promise<void> {
    const limit = Math.max(1, Math.floor(this.dependencies.getConcurrency?.() ?? 1));
    while (this.active < limit && this.queue.length && !this.dependencies.isPaused?.()) {
      const job = this.queue.shift()!;
      this.active++;
      void this.run(job.id, job.controller).finally(() => {
        this.active--;
        void this.drain();
      });
    }
  }

  private async run(id: string, controller: AbortController): Promise<void> {
    const entry = this.store.getState().entries[id];
    const projectId = this.store.getState().projectId;
    const isCurrent = () => !controller.signal.aborted && this.jobs.get(id) === controller && this.store.getState().projectId === projectId;
    if (!entry || !projectId || !isCurrent()) return;
    this.patch(id, { ...entry, status: "encoding" });
    try {
      const original = await this.dependencies.loadOriginal(projectId, entry.source);
      if (!isCurrent()) return;
      const file = toNamedFile(original, entry.source.name);
      const duration = entry.source.metadata.duration;
      let bytesReceived = 0;
      const preview = Number.isFinite(duration) && duration > 0 && entry.source.blob === original ? {
        duration,
        onFragment: (part: ArrayBuffer) => {
          if (!isCurrent()) return;
          const prior = this.fragments.get(controller);
          if (!part.byteLength) {
            this.fragments.delete(controller);
          } else if ((prior?.count ?? 0) < 180 && (prior?.blob.size ?? 0) + part.byteLength <= 12 * 1024 * 1024) {
            // Snapshot a growing MP4 without re-copying past bytes. Existing
            // readers keep a complete immutable prefix of this same job.
            const blob = new Blob(prior ? [prior.blob, part] : [part], { type: "video/mp4" });
            if (prior) { prior.blob = blob; prior.count++; }
            else this.fragments.set(controller, { blob, count: 1 });
          }
        },
        onFrame: (time: number, jpeg: ArrayBuffer) => {
          if (!isCurrent() || !Number.isFinite(time) || time < 0 || time >= duration) return;
          if (!jpeg.byteLength || bytesReceived + jpeg.byteLength > 3 * 1024 * 1024) return;
          const samples = this.anchors.get(controller) ?? new Map<number, Blob>();
          if (samples.size >= 150) return;
          bytesReceived += jpeg.byteLength;
          samples.set(time, new Blob([jpeg], { type: "image/jpeg" }));
          this.anchors.set(controller, samples);
        },
      } : undefined;
      const blob = await this.dependencies.generate(file, entry.preset, (value) => {
        if (!isCurrent()) return;
        const latest = this.store.getState().entries[id];
        if (latest) this.patch(id, { ...latest, progress: Math.max(0, Math.min(1, value)) });
      }, controller.signal, preview);
      if (!isCurrent()) return;
      const dimensions = await this.dependencies.inspect?.(blob);
      if (!isCurrent()) return;
      const maxBytes = this.dependencies.maxBytes ?? (await this.dependencies.getMaxBytes?.()) ?? DEFAULT_MAX_BYTES;
      if (!isCurrent()) return;
      if (blob.size > maxBytes) throw new Error(`Proxy exceeds this preview cache (${Math.round(maxBytes / 1024 / 1024)} MB). Choose a smaller quality.`);
      let bytes = Object.values(this.store.getState().entries).reduce((total, cached) => total + (cached.blob && !cached.persisted ? cached.blob.size : 0), 0);
      const oldest = Object.entries(this.store.getState().entries).filter(([key, cached]) => key !== id && cached.blob && !cached.persisted).sort((a, b) => a[1].createdAt - b[1].createdAt);
      const evicted: string[] = [];
      for (const [key, cached] of oldest) {
        if (bytes + blob.size <= maxBytes) break;
        bytes -= cached.blob!.size;
        evicted.push(key);
      }
      if (evicted.length) this.removeBatch(evicted);
      if (!isCurrent()) return;
      this.patch(id, { ...entry, ...dimensions, status: "ready", progress: 1, blob, createdAt: Date.now() }, true);
    } catch (error) {
      if (isCurrent()) this.patch(id, { ...entry, status: "error", enabled: false, error: error instanceof Error ? error.message : "Could not create a preview proxy." });
    } finally {
      this.anchors.delete(controller);
      this.fragments.delete(controller);
      if (this.jobs.get(id) === controller) this.jobs.delete(id);
    }
  }
}
