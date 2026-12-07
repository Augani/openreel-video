import type {
  Clip,
  MediaItem,
  MediaMetadata,
  Project,
  Subtitle,
  Track,
  Transform,
} from "@openreel/core";
import { createEmptyProject } from "../stores/project";
import { useProjectStore } from "../stores/project-store";
import {
  useAutomationHandoffStore,
  type AutomationHandoffSession,
  type AutomationReviewPoint,
} from "../stores/automation-handoff-store";
import { autoSaveManager } from "./auto-save";
import { loadEngineModules } from "./lazy-engines";
import { saveMediaBlob } from "./media-storage";
import { generateThumbnailFromBlob } from "../utils/media-recovery";

export interface AutomationDraftMedia {
  id: string;
  name: string;
  type: "video" | "audio" | "image";
  url?: string;
  proxyUrl?: string;
  fileSize?: number;
  duration?: number;
  width?: number;
  height?: number;
  frameRate?: number;
}

export interface AutomationDraftClip {
  id?: string;
  mediaId: string;
  startTime: number;
  duration: number;
  inPoint?: number;
  outPoint?: number;
  volume?: number;
  speed?: number;
  opacity?: number;
  transform?: Partial<Transform>;
}

export interface AutomationDraftTrack {
  id?: string;
  name?: string;
  type: "video" | "audio" | "image";
  muted?: boolean;
  locked?: boolean;
  clips: AutomationDraftClip[];
}

export interface AutomationDraftSubtitle {
  id?: string;
  startTime: number;
  endTime: number;
  text: string;
}

export interface AutomationDraftReviewPointInput {
  id?: string;
  time: number;
  label: string;
  reason?: string;
  severity?: "info" | "warning";
  resolved?: boolean;
}

export interface AutomationDraftManifestV1 {
  schema: "openreel-automation-draft";
  version: 1;
  taskId?: string;
  title?: string;
  canvas?: { width: number; height: number; frameRate?: number };
  callbackUrl?: string;
  callbackToken?: string;
  reviewPoints?: AutomationDraftReviewPointInput[];
  media: AutomationDraftMedia[];
  tracks: AutomationDraftTrack[];
  subtitles?: AutomationDraftSubtitle[];
  metadata?: Record<string, unknown>;
  updatedAt?: string;
}

export interface AutomationImportReport {
  projectName: string;
  trackCount: number;
  clipCount: number;
  subtitleCount: number;
  matchedMedia: number;
  missingMedia: string[];
  duration: number;
  totalMediaBytes: number;
  largeMediaWarning: boolean;
}

export interface AutomationImportResult {
  project: Project;
  manifest: AutomationDraftManifestV1;
  report: AutomationImportReport;
}

export interface AutomationLoadOverrides {
  callbackUrl?: string;
  taskId?: string;
  callbackToken?: string;
}

export interface AutomationDeliveryResult {
  mode: "callback" | "download";
  status?: number;
  filename?: string;
  manifest: AutomationDraftManifestV1;
}

type UnknownRecord = Record<string, unknown>;

const MEDIA_EXTENSIONS = new Set([
  ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi",
  ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".heic",
]);

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function finite(value: unknown, fallback = 0): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function nonEmptyText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function basename(value: string): string {
  const withoutQuery = value.split("?")[0]?.split("#")[0] ?? value;
  return withoutQuery.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? value;
}

function extension(value: string): string {
  const name = basename(value);
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

function inferMediaType(value: unknown): "video" | "audio" | "image" {
  if (value === "audio" || value === "image" || value === "video") return value;
  return "video";
}

function defaultTransform(partial?: Partial<Transform>): Transform {
  return {
    position: {
      x: finite(partial?.position?.x, 0),
      y: finite(partial?.position?.y, 0),
    },
    scale: {
      x: finite(partial?.scale?.x, 1) || 1,
      y: finite(partial?.scale?.y, 1) || 1,
    },
    rotation: finite(partial?.rotation, 0),
    anchor: {
      x: finite(partial?.anchor?.x, 0.5),
      y: finite(partial?.anchor?.y, 0.5),
    },
    opacity: Math.max(0, Math.min(1, finite(partial?.opacity, 1))),
    fitMode: partial?.fitMode ?? "contain",
  };
}

export function isAutomationManifestData(data: unknown): boolean {
  const obj = record(data);
  if (!obj) return false;
  if (obj.schema === "openreel-automation-draft") return true;
  return obj.version === 1 && Array.isArray(obj.media) && Array.isArray(obj.tracks);
}

export function parseAutomationManifest(raw: unknown): AutomationDraftManifestV1 {
  const obj = record(raw);
  if (!obj || !isAutomationManifestData(obj)) {
    throw new Error("文件不是有效的自动化草稿清单 (openreel-automation-draft v1)。");
  }
  if (obj.version !== undefined && obj.version !== 1) {
    throw new Error(`不支持的自动化草稿版本: ${String(obj.version)}`);
  }
  if (!Array.isArray(obj.media) || !Array.isArray(obj.tracks)) {
    throw new Error("自动化草稿清单缺少 media 或 tracks 数组。");
  }

  const canvasRaw = record(obj.canvas);
  const canvas = canvasRaw
    ? {
        width: Math.max(1, Math.round(finite(canvasRaw.width, 1920))),
        height: Math.max(1, Math.round(finite(canvasRaw.height, 1080))),
        frameRate: Math.max(1, finite(canvasRaw.frameRate, 30)),
      }
    : undefined;

  const media: AutomationDraftMedia[] = obj.media.map((entry, index) => {
    const item = record(entry);
    if (!item) {
      throw new Error(`media[${index}] 必须是对象。`);
    }
    const id = nonEmptyText(item.id) || `media-${index + 1}`;
    const url = nonEmptyText(item.url) || undefined;
    const proxyUrl = nonEmptyText(item.proxyUrl) || undefined;
    const name = nonEmptyText(item.name) || (url ? basename(url) : "") || id;
    return {
      id,
      name,
      type: inferMediaType(item.type),
      url,
      proxyUrl,
      fileSize: item.fileSize !== undefined ? Math.max(0, finite(item.fileSize, 0)) : undefined,
      duration: item.duration !== undefined ? Math.max(0.1, finite(item.duration, 0.1)) : undefined,
      width: item.width !== undefined ? Math.max(0, finite(item.width, 0)) : undefined,
      height: item.height !== undefined ? Math.max(0, finite(item.height, 0)) : undefined,
      frameRate: item.frameRate !== undefined ? Math.max(0, finite(item.frameRate, 0)) : undefined,
    };
  });

  const tracks: AutomationDraftTrack[] = obj.tracks.map((entry, trackIndex) => {
    const tr = record(entry);
    if (!tr || !Array.isArray(tr.clips)) {
      throw new Error(`tracks[${trackIndex}] 缺少 clips 数组。`);
    }
    const type = inferMediaType(tr.type);
    const clips: AutomationDraftClip[] = tr.clips.map((clipEntry, clipIndex) => {
      const cl = record(clipEntry);
      if (!cl || !nonEmptyText(cl.mediaId)) {
        throw new Error(`tracks[${trackIndex}].clips[${clipIndex}] 缺少 mediaId。`);
      }
      const startTime = Math.max(0, finite(cl.startTime, 0));
      const duration = Math.max(0.01, finite(cl.duration, 0.01));
      const inPoint = Math.max(0, finite(cl.inPoint, 0));
      const outPoint = Math.max(inPoint, finite(cl.outPoint, inPoint + duration));
      const partialTransform = record(cl.transform) as Partial<Transform> | null;
      const opacity = cl.opacity !== undefined
        ? Math.max(0, Math.min(1, finite(cl.opacity, 1)))
        : partialTransform?.opacity !== undefined
          ? Math.max(0, Math.min(1, finite(partialTransform.opacity, 1)))
          : undefined;

      return {
        id: nonEmptyText(cl.id) || `auto-clip-${trackIndex + 1}-${clipIndex + 1}`,
        mediaId: nonEmptyText(cl.mediaId),
        startTime,
        duration,
        inPoint,
        outPoint,
        volume: cl.volume !== undefined ? Math.max(0, finite(cl.volume, 1)) : 1,
        speed: cl.speed !== undefined ? Math.max(0.05, finite(cl.speed, 1)) : 1,
        opacity,
        transform: partialTransform ?? undefined,
      };
    });

    return {
      id: nonEmptyText(tr.id) || `auto-track-${trackIndex + 1}`,
      name: nonEmptyText(tr.name) || `${type === "audio" ? "音频" : type === "image" ? "图片" : "视频"}轨道 ${trackIndex + 1}`,
      type,
      muted: tr.muted === true,
      locked: tr.locked === true,
      clips,
    };
  });

  const subtitles: AutomationDraftSubtitle[] = Array.isArray(obj.subtitles)
    ? obj.subtitles
        .map((entry, index): AutomationDraftSubtitle | null => {
          const sub = record(entry);
          if (!sub) return null;
          const textValue = typeof sub.text === "string" ? sub.text.trim() : "";
          if (!textValue) return null;
          const startTime = Math.max(0, finite(sub.startTime, 0));
          const endTime = Math.max(startTime + 0.05, finite(sub.endTime, startTime + 1));
          return {
            id: nonEmptyText(sub.id) || `auto-sub-${index + 1}`,
            startTime,
            endTime,
            text: textValue,
          };
        })
        .filter((item): item is AutomationDraftSubtitle => item !== null)
    : [];

  const reviewPoints: AutomationDraftReviewPointInput[] = Array.isArray(obj.reviewPoints)
    ? obj.reviewPoints
        .map((entry, index): AutomationDraftReviewPointInput | null => {
          const rp = record(entry);
          if (!rp) return null;
          const label = nonEmptyText(rp.label);
          if (!label) return null;
          const severity = rp.severity === "warning" ? "warning" : "info";
          return {
            id: nonEmptyText(rp.id) || `review-${index + 1}`,
            time: Math.max(0, finite(rp.time, 0)),
            label,
            reason: nonEmptyText(rp.reason) || undefined,
            severity,
            resolved: rp.resolved === true,
          };
        })
        .filter((item): item is AutomationDraftReviewPointInput => item !== null)
    : [];

  return {
    schema: "openreel-automation-draft",
    version: 1,
    taskId: nonEmptyText(obj.taskId) || undefined,
    title: nonEmptyText(obj.title) || undefined,
    canvas,
    callbackUrl: nonEmptyText(obj.callbackUrl) || undefined,
    callbackToken: nonEmptyText(obj.callbackToken) || undefined,
    reviewPoints,
    media,
    tracks,
    subtitles,
    metadata: record(obj.metadata) ?? undefined,
    updatedAt: nonEmptyText(obj.updatedAt) || undefined,
  };
}

export function resolveMediaUrl(url: string, baseManifestUrl?: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (/^(https?:|blob:|data:)/i.test(trimmed)) return trimmed;
  if (!baseManifestUrl) return trimmed;
  try {
    const base =
      typeof window !== "undefined"
        ? new URL(baseManifestUrl, window.location.href)
        : new URL(baseManifestUrl, "http://localhost");
    return new URL(trimmed, base).toString();
  } catch {
    return trimmed;
  }
}

async function fetchMediaBlob(url: string): Promise<Blob | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return await response.blob();
  } catch {
    return null;
  }
}

function findLocalFile(
  media: AutomationDraftMedia,
  localFiles: Array<{ path: string; file: File }>,
): File | null {
  const byId = localFiles.find(
    ({ file }) => file.name.toLowerCase().startsWith(`${media.id.toLowerCase()}.`),
  );
  if (byId) return byId.file;

  const targetNames = [media.name, media.url ? basename(media.url) : ""]
    .map((value) => basename(value).toLowerCase())
    .filter(Boolean);

  for (const candidateName of targetNames) {
    const match = localFiles.find(({ path, file }) =>
      basename(path).toLowerCase() === candidateName ||
      file.name.toLowerCase() === candidateName,
    );
    if (match) return match.file;
  }
  return null;
}

async function buildAndLoadAutomationProject(
  manifest: AutomationDraftManifestV1,
  options: {
    manifestUrl?: string;
    localFiles?: Array<{ path: string; file: File }>;
    onProgress?: (msg: string) => void;
  },
): Promise<AutomationImportResult> {
  const width = manifest.canvas?.width ?? 1920;
  const height = manifest.canvas?.height ?? 1080;
  const frameRate = manifest.canvas?.frameRate ?? 30;
  const title = manifest.title || manifest.taskId || "自动化剪辑草稿";

  const project = createEmptyProject(title, {
    width,
    height,
    frameRate,
    sampleRate: 48_000,
    channels: 2,
  });

  const MOBILE_MEDIA_WARN_BYTES = 150 * 1024 * 1024;
  const isMobileViewport =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 600px)").matches;

  const mediaUrlById: Record<string, string> = {};
  const mediaItems: MediaItem[] = [];
  const mediaById = new Map<string, MediaItem>();
  const missingMedia: string[] = [];
  const localFiles = options.localFiles ?? [];
  let totalMediaBytes = 0;

  for (const [index, entry] of manifest.media.entries()) {
    options.onProgress?.(`正在加载素材 ${index + 1}/${manifest.media.length}: ${entry.name}`);
    let blob: Blob | null = findLocalFile(entry, localFiles);
    const previewSourceUrl = entry.proxyUrl || entry.url || "";
    const resolvedPreviewUrl = previewSourceUrl
      ? resolveMediaUrl(previewSourceUrl, options.manifestUrl)
      : "";
    const resolvedFullUrl = entry.url
      ? resolveMediaUrl(entry.url, options.manifestUrl)
      : "";
    if (entry.url) {
      mediaUrlById[entry.id] = entry.url;
    }

    if (!blob && resolvedPreviewUrl) {
      blob = await fetchMediaBlob(resolvedPreviewUrl);
      if (!blob && entry.proxyUrl && resolvedFullUrl && resolvedFullUrl !== resolvedPreviewUrl) {
        blob = await fetchMediaBlob(resolvedFullUrl);
      }
    }

    if (!blob) {
      missingMedia.push(entry.name);
    } else {
      totalMediaBytes += blob.size;
    }
    if (!blob && entry.fileSize) {
      totalMediaBytes += entry.fileSize;
    }

    const metadata: MediaMetadata = {
      duration: Math.max(0.1, entry.duration ?? 5),
      width: entry.width ?? (entry.type === "audio" ? 0 : width),
      height: entry.height ?? (entry.type === "audio" ? 0 : height),
      frameRate: entry.type === "video" ? (entry.frameRate ?? frameRate) : 0,
      codec: extension(entry.name || resolvedPreviewUrl || resolvedFullUrl).replace(".", "") || entry.type,
      sampleRate: entry.type === "audio" ? 48_000 : 0,
      channels: entry.type === "audio" ? 2 : 0,
      fileSize: blob?.size ?? 0,
      hasVideo: entry.type !== "audio",
      hasAudio: entry.type !== "image",
    };

    const item: MediaItem = {
      id: entry.id,
      name: entry.name,
      type: entry.type,
      fileHandle: null,
      blob,
      metadata,
      thumbnailUrl: null,
      waveformData: null,
      isPlaceholder: !blob,
      originalUrl: entry.url || undefined,
      sourceFile: {
        name: entry.name,
        size: blob?.size ?? 0,
        lastModified: 0,
        path: entry.url || undefined,
      },
    };
    mediaItems.push(item);
    mediaById.set(entry.id, item);
  }

  let clipCount = 0;
  const tracks: Track[] = manifest.tracks.map((rawTrack, trackIndex) => {
    const trackId = rawTrack.id || `auto-track-${trackIndex + 1}`;
    const clips: Clip[] = [];
    rawTrack.clips.forEach((rawClip, clipIndex) => {
      if (!mediaById.has(rawClip.mediaId)) return;
      const startTime = Math.max(0, rawClip.startTime);
      const duration = Math.max(0.01, rawClip.duration);
      const inPoint = Math.max(0, rawClip.inPoint ?? 0);
      const outPoint = Math.max(inPoint, rawClip.outPoint ?? inPoint + duration);
      const transform = defaultTransform({
        ...rawClip.transform,
        opacity: rawClip.opacity ?? rawClip.transform?.opacity ?? 1,
      });
      clips.push({
        id: rawClip.id || `${trackId}-clip-${clipIndex + 1}`,
        mediaId: rawClip.mediaId,
        trackId,
        startTime,
        duration,
        inPoint,
        outPoint,
        effects: [],
        audioEffects: [],
        transform,
        volume: rawClip.volume ?? 1,
        keyframes: [],
        speed: rawClip.speed ?? 1,
        reversed: false,
      });
    });
    clipCount += clips.length;
    const role = rawTrack.type === "audio"
      ? (/音乐|bgm|music|background/i.test(rawTrack.name ?? "")
          ? "music"
          : /对白|口播|人声|配音|dialogue|voice/i.test(rawTrack.name ?? "")
            ? "dialogue"
            : "general")
      : "general";
    return {
      id: trackId,
      type: rawTrack.type,
      name: rawTrack.name || `轨道 ${trackIndex + 1}`,
      role,
      mode: "standard",
      ...(role === "music" ? { syncLock: false } : {}),
      clips,
      transitions: [],
      locked: rawTrack.locked === true,
      hidden: false,
      muted: rawTrack.muted === true,
      solo: false,
    };
  });

  const subtitles: Subtitle[] = (manifest.subtitles ?? []).map((sub, index) => ({
    id: sub.id || `auto-sub-${index + 1}`,
    text: sub.text,
    startTime: sub.startTime,
    endTime: sub.endTime,
    style: {
      fontFamily: "Inter, Noto Sans SC, sans-serif",
      fontSize: 30,
      color: "#ffffff",
      backgroundColor: "rgba(0,0,0,0.28)",
      position: "bottom",
    },
  }));

  const duration = Math.max(
    ...tracks.flatMap((track) => track.clips.map((clip) => clip.startTime + clip.duration)),
    ...subtitles.map((sub) => sub.endTime),
    0,
  );

  const preparedItems: MediaItem[] = [];
  for (const [index, item] of mediaItems.entries()) {
    if (!(item.blob instanceof Blob)) {
      preparedItems.push(item);
      continue;
    }
    options.onProgress?.(`正在缓存素材 ${index + 1}/${mediaItems.length}…`);
    await saveMediaBlob(project.id, item.id, item.blob, item.metadata);
    const thumbnailUrl = await generateThumbnailFromBlob(item.blob, item.type);
    preparedItems.push({ ...item, thumbnailUrl });
  }

  const finalProject: Project = {
    ...project,
    mediaLibrary: { items: preparedItems },
    timeline: {
      ...project.timeline,
      tracks,
      subtitles,
      duration,
      markers: [],
    },
  };

  await loadEngineModules();
  useProjectStore.getState().loadProject(finalProject);
  options.onProgress?.("正在保存可编辑草稿…");
  await autoSaveManager.forceSave(finalProject);

  const reviewPoints: AutomationReviewPoint[] = (manifest.reviewPoints ?? []).map(
    (point, index) => ({
      id: point.id || `review-${index + 1}`,
      time: point.time,
      label: point.label,
      reason: point.reason,
      severity: point.severity ?? "info",
      resolved: point.resolved === true,
    }),
  );

  useAutomationHandoffStore.getState().setSession({
    projectId: finalProject.id,
    taskId: manifest.taskId,
    title: finalProject.name,
    manifestUrl: options.manifestUrl,
    callbackUrl: manifest.callbackUrl,
    callbackToken: manifest.callbackToken,
    mediaUrlById,
    reviewPoints,
  });

  return {
    project: finalProject,
    manifest,
    report: {
      projectName: finalProject.name,
      trackCount: tracks.length,
      clipCount,
      subtitleCount: subtitles.length,
      matchedMedia: preparedItems.filter((item) => !item.isPlaceholder).length,
      missingMedia,
      duration,
      totalMediaBytes,
      largeMediaWarning: isMobileViewport && totalMediaBytes > MOBILE_MEDIA_WARN_BYTES,
    },
  };
}

export async function loadAutomationManifestFromUrl(
  manifestUrl: string,
  overrides?: AutomationLoadOverrides,
  onProgress?: (msg: string) => void,
): Promise<AutomationImportResult> {
  onProgress?.("正在获取自动化草稿清单…");
  const response = await fetch(manifestUrl);
  if (!response.ok) {
    throw new Error(`无法获取自动化草稿 (${response.status} ${response.statusText})`);
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    throw new Error("自动化草稿不是有效的 JSON。", { cause: error });
  }

  const parsed = parseAutomationManifest(raw);
  const manifest: AutomationDraftManifestV1 = {
    ...parsed,
    taskId: overrides?.taskId || parsed.taskId,
    callbackUrl: overrides?.callbackUrl || parsed.callbackUrl,
    callbackToken: overrides?.callbackToken || parsed.callbackToken,
  };

  return buildAndLoadAutomationProject(manifest, {
    manifestUrl,
    onProgress,
  });
}

export async function importAutomationManifestFiles(
  files: File[],
  onProgress?: (msg: string) => void,
): Promise<AutomationImportResult> {
  onProgress?.("正在解析自动化草稿文件…");
  let manifest: AutomationDraftManifestV1 | null = null;
  const localFiles: Array<{ path: string; file: File }> = [];

  for (const file of files) {
    if (/\.json$/i.test(file.name)) {
      try {
        const parsed = JSON.parse(await file.text()) as unknown;
        if (isAutomationManifestData(parsed)) {
          manifest = parseAutomationManifest(parsed);
          continue;
        }
      } catch {
        // Non-manifest JSON or invalid JSON; keep checking other files.
      }
    }
    if (MEDIA_EXTENSIONS.has(extension(file.name))) {
      localFiles.push({ path: file.webkitRelativePath || file.name, file });
    }
  }

  if (!manifest) {
    throw new Error("未找到有效的自动化草稿 JSON 清单。");
  }

  return buildAndLoadAutomationProject(manifest, {
    localFiles,
    onProgress,
  });
}

export interface SerializeManifestOptions {
  includeSubtitles?: boolean;
}

export function serializeProjectToAutomationManifest(
  project: Project,
  session?: AutomationHandoffSession | null,
  options?: SerializeManifestOptions,
): AutomationDraftManifestV1 {
  const includeSubtitles = options?.includeSubtitles !== false;
  const mediaUrlById = session?.mediaUrlById ?? {};
  const media: AutomationDraftMedia[] = project.mediaLibrary.items.map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type,
    url: mediaUrlById[item.id] ?? item.originalUrl,
    duration: item.metadata.duration,
    width: item.metadata.width || undefined,
    height: item.metadata.height || undefined,
    frameRate: item.metadata.frameRate || undefined,
  }));

  const tracks: AutomationDraftTrack[] = project.timeline.tracks
    .filter(
      (track): track is Track & { type: "video" | "audio" | "image" } =>
        track.type === "video" || track.type === "audio" || track.type === "image",
    )
    .map((track) => ({
      id: track.id,
      name: track.name,
      type: track.type,
      muted: track.muted,
      locked: track.locked,
      clips: track.clips.map((clip) => ({
        id: clip.id,
        mediaId: clip.mediaId,
        startTime: clip.startTime,
        duration: clip.duration,
        inPoint: clip.inPoint,
        outPoint: clip.outPoint,
        volume: clip.volume,
        speed: clip.speed,
        opacity: clip.transform.opacity,
        transform: clip.transform,
      })),
    }));

  const subtitles: AutomationDraftSubtitle[] = includeSubtitles
    ? project.timeline.subtitles.map((sub) => ({
        id: sub.id,
        startTime: sub.startTime,
        endTime: sub.endTime,
        text: sub.text,
      }))
    : [];

  return {
    schema: "openreel-automation-draft",
    version: 1,
    taskId: session?.taskId,
    title: project.name,
    canvas: {
      width: project.settings.width,
      height: project.settings.height,
      frameRate: project.settings.frameRate,
    },
    callbackUrl: session?.callbackUrl,
    reviewPoints: session?.reviewPoints.map((point) => ({
      id: point.id,
      time: point.time,
      label: point.label,
      reason: point.reason,
      severity: point.severity,
      resolved: point.resolved,
    })),
    media,
    tracks,
    subtitles,
    updatedAt: new Date().toISOString(),
  };
}

function safeDraftFilename(title: string, clean = false): string {
  const cleaned = title.replace(/[^\w\u4e00-\u9fa5.-]+/g, "_").replace(/^_+|_+$/g, "");
  return `${cleaned || "automation-draft"}${clean ? ".clean" : ""}.automation-draft.json`;
}

export function downloadAutomationDraftJson(
  project: Project,
  session?: AutomationHandoffSession | null,
  options?: SerializeManifestOptions,
): AutomationDeliveryResult {
  const manifest = serializeProjectToAutomationManifest(project, session, options);
  const clean = options?.includeSubtitles === false;
  const filename = safeDraftFilename(manifest.title || manifest.taskId || "automation-draft", clean);
  const blob = new Blob([JSON.stringify(manifest, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return { mode: "download", filename, manifest };
}

export async function deliverAutomationDraft(
  project: Project,
  session?: AutomationHandoffSession | null,
): Promise<AutomationDeliveryResult> {
  const manifest = serializeProjectToAutomationManifest(project, session);
  if (!session?.callbackUrl) {
    const result = downloadAutomationDraftJson(project, session);
    useAutomationHandoffStore.getState().markDelivered();
    return result;
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (session.callbackToken) {
    headers.Authorization = `Bearer ${session.callbackToken}`;
  }

  try {
    const response = await fetch(session.callbackUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(manifest),
    });
    if (!response.ok) {
      throw new Error(`回调服务返回 ${response.status} ${response.statusText}`.trim());
    }
    useAutomationHandoffStore.getState().markDelivered();
    return { mode: "callback", status: response.status, manifest };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAutomationHandoffStore.getState().setDeliveryError(message);
    throw error;
  }
}
