import type {
  Clip,
  MediaItem,
  MediaMetadata,
  Project,
  Subtitle,
  Track,
  Transform,
} from "@openreel/core";
import { unzipSync } from "fflate";
import { createEmptyProject } from "../stores/project";
import { useProjectStore } from "../stores/project-store";
import { autoSaveManager } from "./auto-save";
import {
  decryptJianyingDraftBytes,
  JianyingDraftDecryptError,
} from "./jianying-draft-crypto";
import { saveMediaBlob } from "./media-storage";
import { generateThumbnailFromBlob } from "../utils/media-recovery";

const MICROSECONDS_PER_SECOND = 1_000_000;
const MAX_DRAFT_BYTES = 32 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 4 * 1024 * 1024 * 1024;
const MEDIA_EXTENSIONS = new Set([
  ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi",
  ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".heic",
]);

type UnknownRecord = Record<string, unknown>;

interface DraftMaterial {
  id: string;
  name: string;
  path: string;
  type: "video" | "audio" | "image";
  duration: number;
  width: number;
  height: number;
  frameRate: number;
  file: File | null;
}

interface DraftCandidate {
  json: UnknownRecord;
  path: string;
  archive: { file: File; bytes: Uint8Array } | null;
  score: number;
}

export interface JianyingImportReport {
  projectName: string;
  trackCount: number;
  clipCount: number;
  subtitleCount: number;
  matchedMedia: number;
  missingMedia: string[];
  duration: number;
}

export interface JianyingImportResult {
  project: Project;
  report: JianyingImportReport;
}

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function records(value: unknown): UnknownRecord[] {
  return Array.isArray(value)
    ? value.map(record).filter((item): item is UnknownRecord => item !== null)
    : [];
}

function finite(value: unknown, fallback = 0): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function basename(value: string): string {
  return value.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? value;
}

function extension(value: string): string {
  const name = basename(value);
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

function mimeFor(value: string): string {
  const ext = extension(value);
  const types: Record<string, string> = {
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/mp4",
    ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
    ".aac": "audio/aac", ".flac": "audio/flac", ".ogg": "audio/ogg",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp",
    ".heic": "image/heic",
  };
  return types[ext] ?? "application/octet-stream";
}

function stableId(prefix: string, value: string, index: number): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  return `${prefix}-${cleaned || index}`;
}

function micros(value: unknown): number {
  return Math.max(0, finite(value) / MICROSECONDS_PER_SECOND);
}

function draftScore(value: UnknownRecord): number {
  return records(value.tracks).reduce(
    (total, track) => total + records(track.segments).length * 10 + 1,
    0,
  );
}

function isDraftName(name: string): boolean {
  return /^(draft_content|draft_info)\.json$/i.test(basename(name));
}

function decodeDraftText(data: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/^\uFEFF/, "");
  } catch (error) {
    throw new Error("剪映草稿不是有效的 UTF-8 文件。", { cause: error });
  }
}

function parseDraftValue(value: string): UnknownRecord {
  const parsed = JSON.parse(value) as unknown;
  const draft = record(parsed);
  if (!draft || !Array.isArray(draft.tracks) || !record(draft.materials)) {
    throw new Error("文件不是可识别的剪映草稿。");
  }
  return draft;
}

export async function parseDraftJson(data: Uint8Array): Promise<UnknownRecord> {
  const decoded = decodeDraftText(data);
  if (decoded.trimStart().startsWith("{")) return parseDraftValue(decoded);

  try {
    return parseDraftValue(decodeDraftText(await decryptJianyingDraftBytes(data)));
  } catch (error) {
    if (error instanceof JianyingDraftDecryptError) throw error;
    throw new Error("剪映加密草稿解密后不是有效的 JSON。", { cause: error });
  }
}

function materialRecords(draft: UnknownRecord): UnknownRecord[] {
  const materials = record(draft.materials);
  if (!materials) return [];
  return ["videos", "audios", "images"]
    .flatMap((key) => records(materials[key]))
    .filter((material, index, all) =>
      all.findIndex((candidate) => text(candidate.id) === text(material.id)) === index);
}

function materialKind(material: UnknownRecord): DraftMaterial["type"] {
  const type = text(material.type).toLowerCase();
  const path = text(material.path) || text(material.material_name);
  if (type === "photo" || type === "image" || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".heic"].includes(extension(path))) {
    return "image";
  }
  return type.includes("audio") || [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"].includes(extension(path))
    ? "audio"
    : "video";
}

function chooseMaterialFile(
  material: UnknownRecord,
  files: Array<{ path: string; file: File }>,
): File | null {
  const wantedPath = text(material.path).replace(/\\/g, "/").toLowerCase();
  const wantedName = basename(wantedPath);
  const byPath = files.find(({ path }) =>
    wantedPath && path.replace(/\\/g, "/").toLowerCase().endsWith(wantedPath));
  if (byPath) return byPath.file;
  return files.find(({ path }) => basename(path).toLowerCase() === wantedName)?.file ?? null;
}

function materialItems(
  draft: UnknownRecord,
  files: Array<{ path: string; file: File }>,
  settings: { frameRate: number },
): { items: MediaItem[]; byDraftId: Map<string, MediaItem> } {
  const items: MediaItem[] = [];
  const byDraftId = new Map<string, MediaItem>();
  materialRecords(draft).forEach((material, index) => {
    const draftId = text(material.id);
    const path = text(material.path);
    const name = text(material.material_name) || text(material.name) || basename(path) || `素材-${index + 1}`;
    if (!draftId) return;
    const type = materialKind(material);
    const file = chooseMaterialFile(material, files);
    const duration = Math.max(micros(material.duration), 0.1);
    const metadata: MediaMetadata = {
      duration,
      width: Math.max(0, finite(material.width)),
      height: Math.max(0, finite(material.height)),
      frameRate: type === "video" ? Math.max(1, finite(material.framerate, settings.frameRate)) : 0,
      codec: extension(path).replace(".", "") || type,
      sampleRate: type === "audio" ? 48_000 : 0,
      channels: type === "audio" ? 2 : 0,
      fileSize: file?.size ?? 0,
      hasVideo: type !== "audio",
      hasAudio: type !== "image",
    };
    const item: MediaItem = {
      id: stableId("jianying-media", draftId, index),
      name: file?.name || name,
      type,
      fileHandle: null,
      blob: file,
      metadata,
      thumbnailUrl: null,
      waveformData: null,
      isPlaceholder: !file,
      originalUrl: path || undefined,
      sourceFile: {
        name: file?.name || name,
        size: file?.size ?? 0,
        lastModified: file?.lastModified ?? 0,
        path: path || undefined,
      },
    };
    items.push(item);
    byDraftId.set(draftId, item);
  });
  return { items, byDraftId };
}

function colorFromTextMaterial(material: UnknownRecord): string {
  const content = text(material.content);
  if (!content) return "#ffffff";
  try {
    const parsed = record(JSON.parse(content));
    const style = records(parsed?.styles)[0];
    const solid = record(record(record(style?.fill)?.content)?.solid);
    const channels = Array.isArray(solid?.color) ? solid.color : null;
    if (channels?.length === 3) {
      return `#${channels.map((channel) =>
        Math.max(0, Math.min(255, Math.round(finite(channel) * 255)))
          .toString(16).padStart(2, "0")).join("")}`;
    }
  } catch {
    return "#ffffff";
  }
  return "#ffffff";
}

function subtitleText(material: UnknownRecord): string {
  const content = text(material.content);
  if (!content) return "";
  try {
    return text(record(JSON.parse(content))?.text);
  } catch {
    return "";
  }
}

function transformFor(segment: UnknownRecord, project: Project): Transform {
  const clip = record(segment.clip);
  const position = record(clip?.transform);
  const scale = record(clip?.scale);
  return {
    position: {
      x: project.settings.width * finite(position?.x),
      y: project.settings.height * finite(position?.y),
    },
    scale: {
      x: finite(scale?.x, 1) || 1,
      y: finite(scale?.y, 1) || 1,
    },
    rotation: finite(clip?.rotation),
    anchor: { x: 0.5, y: 0.5 },
    opacity: Math.max(0, Math.min(1, finite(clip?.alpha, 1))),
    fitMode: "contain",
  };
}

function clipFor(
  segment: UnknownRecord,
  trackId: string,
  media: MediaItem,
  project: Project,
  index: number,
): Clip {
  const target = record(segment.target_timerange);
  const source = record(segment.source_timerange);
  const startTime = micros(target?.start);
  const duration = Math.max(0, micros(target?.duration));
  const inPoint = micros(source?.start);
  return {
    id: stableId("jianying-clip", text(segment.id), index),
    mediaId: media.id,
    trackId,
    startTime,
    duration,
    inPoint,
    outPoint: inPoint + Math.max(0, micros(source?.duration)) || inPoint + duration,
    effects: [],
    audioEffects: [],
    transform: transformFor(segment, project),
    volume: Math.max(0, finite(segment.volume, 1)),
    keyframes: [],
    speed: Math.max(0.01, finite(segment.speed, 1)),
    reversed: segment.reverse === true,
    metadata: { jianyingSegmentId: text(segment.id) || undefined },
  };
}

function importName(draft: UnknownRecord, path: string, sourceName: string): string {
  const draftName = text(draft.name);
  if (draftName) return draftName;
  const parent = path.replace(/\\/g, "/").split("/").filter(Boolean).at(-2);
  if (parent && !isDraftName(parent)) return parent;
  return sourceName.replace(/\.(zip|json)$/i, "") || "剪映草稿";
}

export function convertJianyingDraft(
  draft: UnknownRecord,
  files: Array<{ path: string; file: File }>,
  sourceName: string,
  draftPath = "",
): { project: Project; report: JianyingImportReport } {
  const canvas = record(draft.canvas_config);
  const project = createEmptyProject(
    importName(draft, draftPath, sourceName),
    {
      width: Math.max(1, Math.round(finite(canvas?.width, 1920))),
      height: Math.max(1, Math.round(finite(canvas?.height, 1080))),
      frameRate: Math.max(1, finite(draft.fps, 30)),
      sampleRate: 48_000,
      channels: 2,
    },
  );
  const media = materialItems(draft, files, project.settings);
  const materialsById = new Map(
    [
      ...materialRecords(draft),
      ...records(record(draft.materials)?.texts),
    ].map((material, index) => [
      text(material.id),
      { material, index },
    ]),
  );
  const tracks: Track[] = [];
  const subtitles: Subtitle[] = [];
  let clipCount = 0;

  records(draft.tracks).forEach((rawTrack, trackIndex) => {
    const rawType = text(rawTrack.type).toLowerCase();
    if (rawType === "text") {
      records(rawTrack.segments).forEach((segment, segmentIndex) => {
        const material = materialsById.get(text(segment.material_id))?.material;
        const value = material ? subtitleText(material) : "";
        if (!value) return;
        const target = record(segment.target_timerange);
        const startTime = micros(target?.start);
        const endTime = startTime + Math.max(0, micros(target?.duration));
        const clip = record(segment.clip);
        const y = finite(record(clip?.transform)?.y);
        subtitles.push({
          id: stableId("jianying-subtitle", text(segment.id), segmentIndex),
          text: value,
          startTime,
          endTime,
          style: {
            fontFamily: "Inter, Noto Sans SC, sans-serif",
            fontSize: 30,
            color: material ? colorFromTextMaterial(material) : "#ffffff",
            backgroundColor: "rgba(0,0,0,0.28)",
            position: y < -0.25 ? "bottom" : y > 0.25 ? "top" : "center",
          },
        });
      });
      return;
    }
    if (rawType !== "video" && rawType !== "audio") return;
    const trackId = stableId("jianying-track", text(rawTrack.id), trackIndex);
    const clips: Clip[] = [];
    records(rawTrack.segments).forEach((segment, segmentIndex) => {
      const mediaItem = media.byDraftId.get(text(segment.material_id));
      if (!mediaItem) return;
      const clip = clipFor(segment, trackId, mediaItem, project, segmentIndex);
      if (clip.duration <= 0) return;
      clips.push(clip);
    });
    if (!clips.length) return;
    clipCount += clips.length;
    const name = text(rawTrack.name) || `${rawType === "audio" ? "音频" : "视频"}轨道 ${trackIndex + 1}`;
    const role = rawType === "audio"
      ? (/音乐|bgm|background/i.test(name) ? "music" : /对白|人声|配音|dialogue/i.test(name) ? "dialogue" : "general")
      : "general";
    tracks.push({
      id: trackId,
      type: rawType,
      name,
      role,
      mode: "standard",
      clips,
      transitions: [],
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
    });
  });

  const duration = Math.max(
    micros(draft.duration),
    ...tracks.flatMap((track) => track.clips.map((clip) => clip.startTime + clip.duration)),
    ...subtitles.map((subtitle) => subtitle.endTime),
    0,
  );
  const report: JianyingImportReport = {
    projectName: project.name,
    trackCount: tracks.length,
    clipCount,
    subtitleCount: subtitles.length,
    matchedMedia: media.items.filter((item) => !!item.blob).length,
    missingMedia: media.items.filter((item) => !item.blob).map((item) => item.name),
    duration,
  };
  return {
    project: {
      ...project,
      mediaLibrary: { items: media.items },
      timeline: {
        ...project.timeline,
        tracks,
        subtitles,
        duration,
        markers: [],
      },
    },
    report,
  };
}

async function readDraftCandidate(files: File[]): Promise<{
  candidate: DraftCandidate;
  looseMedia: Array<{ path: string; file: File }>;
}> {
  const candidates: DraftCandidate[] = [];
  const looseMedia: Array<{ path: string; file: File }> = [];
  let firstDraftError: unknown = null;
  for (const file of files) {
    if (file.size > MAX_PACKAGE_BYTES) {
      throw new Error("草稿包超过 4 GB，手机浏览器无法稳定解压。");
    }
    if (/\.zip$/i.test(file.name)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const drafts = unzipSync(bytes, {
        filter: (entry) => isDraftName(entry.name) && entry.originalSize <= MAX_DRAFT_BYTES,
      });
      for (const [path, data] of Object.entries(drafts)) {
        try {
          const json = await parseDraftJson(data);
          candidates.push({ json, path, archive: { file, bytes }, score: draftScore(json) });
        } catch (error) {
          firstDraftError ??= error;
          // Another draft file in the archive may still be valid.
        }
      }
    } else if (isDraftName(file.name)) {
      if (file.size > MAX_DRAFT_BYTES) throw new Error("剪映草稿 JSON 超过 32 MB。");
      try {
        const json = await parseDraftJson(new Uint8Array(await file.arrayBuffer()));
        candidates.push({ json, path: file.name, archive: null, score: draftScore(json) });
      } catch (error) {
        firstDraftError ??= error;
      }
    } else if (MEDIA_EXTENSIONS.has(extension(file.name))) {
      looseMedia.push({ path: file.webkitRelativePath || file.name, file });
    }
  }
  const candidate = candidates.sort((a, b) =>
    b.score - a.score || a.path.split("/").length - b.path.split("/").length)[0];
  if (!candidate) {
    if (firstDraftError instanceof Error) throw firstDraftError;
    throw new Error("没有找到 draft_content.json。请选择剪映草稿 ZIP，或同时选择草稿 JSON 和素材文件。");
  }
  return { candidate, looseMedia };
}

async function readArchiveMedia(
  candidate: DraftCandidate,
  looseMedia: Array<{ path: string; file: File }>,
): Promise<Array<{ path: string; file: File }>> {
  if (!candidate.archive) return looseMedia;
  const wanted = new Set(
    materialRecords(candidate.json)
      .map((material) => basename(text(material.path) || text(material.material_name)).toLowerCase())
      .filter(Boolean),
  );
  const entries = unzipSync(candidate.archive.bytes, {
    filter: (entry) => wanted.has(basename(entry.name).toLowerCase()),
  });
  return [
    ...looseMedia,
    ...Object.entries(entries).map(([path, bytes]) => ({
      path,
      file: new File([new Uint8Array(bytes)], basename(path), { type: mimeFor(path) }),
    })),
  ];
}

export async function importJianyingDraftFiles(
  files: File[],
  onProgress?: (message: string) => void,
): Promise<JianyingImportResult> {
  onProgress?.("正在读取剪映草稿…");
  const { candidate, looseMedia } = await readDraftCandidate(files);
  const media = await readArchiveMedia(candidate, looseMedia);
  onProgress?.("正在转换轨道和时间线…");
  const result = convertJianyingDraft(candidate.json, media, candidate.archive?.file.name ?? candidate.path, candidate.path);
  const preparedItems: MediaItem[] = [];
  for (const [index, item] of result.project.mediaLibrary.items.entries()) {
    if (!(item.blob instanceof Blob)) {
      preparedItems.push(item);
      continue;
    }
    onProgress?.(`正在保存素材 ${index + 1}/${result.project.mediaLibrary.items.length}…`);
    await saveMediaBlob(result.project.id, item.id, item.blob, item.metadata);
    const thumbnailUrl = await generateThumbnailFromBlob(item.blob, item.type);
    preparedItems.push({ ...item, thumbnailUrl });
  }
  const project: Project = {
    ...result.project,
    mediaLibrary: { items: preparedItems },
  };
  useProjectStore.getState().loadProject(project);
  onProgress?.("正在保存可编辑项目…");
  await autoSaveManager.forceSave(project);
  return { project, report: result.report };
}
