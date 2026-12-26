import type { Project } from "@openreel/core/types/project";
import { effectiveDeinterlace, effectiveFieldOrder, effectivePixelAspect, interpretedDisplaySize } from "@openreel/core/media/interpretation";

/**
 * Compact, token-efficient, blob-free views of the project for the agent's read
 * tools. All times are seconds (float).
 */

export interface EditorStateView {
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly settings: {
      readonly width: number;
      readonly height: number;
      readonly fps: number;
    };
  };
  readonly durationSec: number;
  readonly trackCount: number;
  readonly clipCount: number;
  readonly mediaCount: number;
  readonly overlayCount: number;
  readonly subtitleCount: number;
  /** Present once the project has sequences. Every figure above describes the ACTIVE sequence. */
  readonly sequences?: {
    readonly count: number;
    readonly activeSequenceId?: string;
    readonly activeSequenceName?: string;
  };
  readonly creation?: {
    readonly version: string;
    readonly assetCount: number;
    readonly sceneCount: number;
    readonly activeSceneId?: string;
    readonly operationCount: number;
  };
}

interface MediaView {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly durationSec?: number;
  readonly width?: number;
  readonly height?: number;
  /** Video only: how the footage is read (overrides merged over what the file reports). */
  readonly interpretation?: {
    readonly pixelAspectRatio: number;
    readonly displayWidth: number;
    readonly displayHeight: number;
    readonly fieldOrder: string;
    readonly deinterlace: string;
    /** What the file itself reports, when the importer could read it. */
    readonly detectedPixelAspectRatio?: number;
    readonly detectedFieldOrder?: string;
    readonly overridden: boolean;
  };
}

interface TrackView {
  readonly index: number;
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly locked: boolean;
  /** Sync Lock (absent in saved projects means on). */
  readonly syncLock: boolean;
  readonly hidden: boolean;
  readonly muted: boolean;
  readonly solo: boolean;
  /** Solo Safe: stays audible while other tracks are soloed. */
  readonly soloSafe: boolean;
  readonly clipCount: number;
}

export interface ClipView {
  readonly id: string;
  readonly trackIndex: number;
  readonly trackType: string;
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
  readonly mediaId?: string;
  readonly speed: number;
  readonly hasEffects: boolean;
  readonly hasColorGrading: boolean;
}

export interface ListPage {
  readonly offset?: number;
  readonly limit?: number;
}

export interface ClipFilter extends ListPage {
  readonly trackIndex?: number;
  readonly mediaId?: string;
  readonly fromSec?: number;
  readonly toSec?: number;
}

// Match slice(offset, offset + limit) for existing MCP clients, including
// fractional bounds. Unpaged callers still receive the entire list.
function pageBounds({ offset = 0, limit }: ListPage) {
  const start = Math.max(0, offset);
  const end = limit === undefined ? Infinity : start + Math.max(0, limit);
  return { start: Math.trunc(start) || 0, end: Math.trunc(end) || 0 };
}

interface RawClip {
  id: string;
  mediaId?: string;
  startTime: number;
  duration: number;
  speed?: number;
  effects?: unknown[];
  colorGrading?: unknown;
}

interface RawTrack {
  id: string;
  type: string;
  name: string;
  locked?: boolean;
  syncLock?: boolean;
  hidden?: boolean;
  muted?: boolean;
  solo?: boolean;
  soloSafe?: boolean;
  clips: RawClip[];
}

function tracks(project: Project): RawTrack[] {
  return project.timeline.tracks as unknown as RawTrack[];
}

export function serializeEditorState(project: Project): EditorStateView {
  const ts = tracks(project);
  const creation = project.creation;
  return {
    project: {
      id: project.id,
      name: project.name,
      settings: {
        width: project.settings.width,
        height: project.settings.height,
        fps: project.settings.frameRate,
      },
    },
    durationSec: project.timeline.duration,
    trackCount: ts.length,
    clipCount: ts.reduce((sum, t) => sum + t.clips.length, 0),
    mediaCount: project.mediaLibrary.items.length,
    overlayCount:
      (project.textClips?.length ?? 0) +
      (project.shapeClips?.length ?? 0) +
      (project.svgClips?.length ?? 0) +
      (project.stickerClips?.length ?? 0) +
      (project.motionInstances?.length ?? 0),
    subtitleCount: project.timeline.subtitles?.length ?? 0,
    sequences: project.sequences
      ? {
          count: project.sequences.length,
          activeSequenceId: project.activeSequenceId,
          activeSequenceName: project.sequences.find((s) => s.id === project.activeSequenceId)?.name,
        }
      : undefined,
    creation: creation
      ? {
          version: creation.version,
          assetCount: creation.assets.length,
          sceneCount: creation.scenes.length,
          activeSceneId: creation.activeSceneId,
          operationCount: creation.operationHistory.length,
        }
      : undefined,
  };
}

export function listMedia(project: Project, page?: ListPage): MediaView[] {
  const items = project.mediaLibrary.items;
  const { start, end } = pageBounds(page ?? {});
  const selected = start > 0 || end < items.length ? items.slice(start, end) : items;
  return selected.map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type,
    durationSec: item.metadata?.duration,
    width: item.metadata?.width,
    height: item.metadata?.height,
    ...(item.type === "video" && item.metadata
      ? {
          interpretation: {
            pixelAspectRatio: effectivePixelAspect(item),
            displayWidth: interpretedDisplaySize(item).width,
            displayHeight: interpretedDisplaySize(item).height,
            fieldOrder: effectiveFieldOrder(item),
            deinterlace: effectiveDeinterlace(item),
            ...(item.metadata.pixelAspectRatio !== undefined ? { detectedPixelAspectRatio: item.metadata.pixelAspectRatio } : {}),
            ...(item.metadata.fieldOrder !== undefined ? { detectedFieldOrder: item.metadata.fieldOrder } : {}),
            overridden: item.interpretation !== undefined,
          },
        }
      : {}),
  }));
}

export function listTracks(project: Project, page?: ListPage): TrackView[] {
  const all = tracks(project);
  const { start, end } = pageBounds(page ?? {});
  const selected = start > 0 || end < all.length ? all.slice(start, end) : all;
  return selected.map((t, index) => ({
    index: start + index,
    id: t.id,
    type: t.type,
    name: t.name,
    locked: t.locked ?? false,
    syncLock: t.syncLock !== false,
    hidden: t.hidden ?? false,
    muted: t.muted ?? false,
    solo: t.solo ?? false,
    soloSafe: t.soloSafe === true,
    clipCount: t.clips.length,
  }));
}

export function listClips(project: Project, filter: ClipFilter = {}): ClipView[] {
  const result: ClipView[] = [];
  const { start, end } = pageBounds(filter);
  if (start >= end) return result;
  const unfiltered = filter.mediaId === undefined && filter.fromSec === undefined && filter.toSec === undefined;
  let matched = 0;
  const ts = tracks(project);
  for (let trackIndex = 0; trackIndex < ts.length; trackIndex++) {
    if (filter.trackIndex !== undefined && filter.trackIndex !== trackIndex) {
      continue;
    }
    const track = ts[trackIndex];
    // A deep unfiltered page can jump straight over earlier tracks and clips.
    const skip = unfiltered ? Math.min(Math.max(0, start - matched), track.clips.length) : 0;
    matched += skip;
    for (let index = skip; index < track.clips.length; index++) {
      const clip = track.clips[index];
      if (filter.mediaId !== undefined && clip.mediaId !== filter.mediaId) continue;
      const startSec = clip.startTime;
      const endSec = clip.startTime + clip.duration;
      if (filter.fromSec !== undefined && endSec < filter.fromSec) continue;
      if (filter.toSec !== undefined && startSec > filter.toSec) continue;
      const matchIndex = matched++;
      if (matchIndex < start) continue;
      result.push({
        id: clip.id,
        trackIndex,
        trackType: track.type,
        startSec,
        endSec,
        durationSec: clip.duration,
        mediaId: clip.mediaId,
        speed: clip.speed ?? 1,
        hasEffects: (clip.effects?.length ?? 0) > 0,
        hasColorGrading: clip.colorGrading != null,
      });
      if (matched >= end) return result;
    }
  }
  return result;
}

export function getClipDetail(
  project: Project,
  clipId: string,
): Record<string, unknown> | undefined {
  const ts = tracks(project);
  for (let trackIndex = 0; trackIndex < ts.length; trackIndex++) {
    const clip = ts[trackIndex].clips.find((c) => c.id === clipId);
    if (clip) {
      return { ...clip, trackIndex, trackType: ts[trackIndex].type };
    }
  }
  return undefined;
}

/** Resolve a clip by id, 0-based index, or `atSec`+trackIndex to its id. */
export function resolveClipId(
  project: Project,
  ref: { id?: string; index?: number; atSec?: number; trackIndex?: number },
): string | undefined {
  const ts = tracks(project);
  if (ref.id) {
    for (const t of ts) if (t.clips.some((c) => c.id === ref.id)) return ref.id;
    return undefined;
  }
  if (ref.trackIndex !== undefined && ref.index !== undefined) {
    return ts[ref.trackIndex]?.clips[ref.index]?.id;
  }
  if (ref.index !== undefined) {
    const flat = ts.flatMap((t) => t.clips);
    return flat[ref.index]?.id;
  }
  if (ref.atSec !== undefined) {
    const candidates = ts
      .filter((_, i) => ref.trackIndex === undefined || i === ref.trackIndex)
      .flatMap((t) => t.clips)
      .filter(
        (c) => ref.atSec! >= c.startTime && ref.atSec! < c.startTime + c.duration,
      );
    return candidates[0]?.id;
  }
  return undefined;
}
