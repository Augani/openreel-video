import type { MediaItem } from "@openreel/core";
import { effectivePixelAspect } from "@openreel/core/media/interpretation";
import { getMediaBridge } from "../bridges/media-bridge";
import { previewProxyCache } from "../stores/preview-proxy-store";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";
import { findMediaItem } from "./media-lookup";

interface FilmstripJob {
  projectId: string;
  id: string;
  file: WeakRef<Blob>;
  poster: string;
}

// A batch import should never open a full-resolution decoder per file.
const waiting = new Map<string, FilmstripJob>();
let scheduled = false;

function current(job: FilmstripJob) {
  const project = useProjectStore.getState().project;
  if (project.id !== job.projectId) return;
  const item = findMediaItem(project.mediaLibrary.items, job.id);
  if (!item?.blob || item.blob !== job.file.deref() || item.thumbnailUrl !== job.poster ||
      item.filmstripThumbnails?.length !== 1 || item.isPlaceholder || item.isPending) return;
  // Interpret Footage owns non-square thumbnails and any in-progress refresh.
  if (Math.abs(effectivePixelAspect(item) - 1) > 1e-6 || item.thumbnailPixelAspect) return;
  return item;
}

function release(thumbs: { dataUrl: string }[], poster: string) {
  for (const url of new Set(thumbs.map(t => t.dataUrl))) {
    if (url !== poster && url.startsWith("blob:")) URL.revokeObjectURL(url);
  }
}

function editorBusy() {
  const timeline = useTimelineStore.getState();
  return timeline.playbackState === "playing" || timeline.isScrubbing ||
    useUIStore.getState().exportState.isExporting;
}

async function generate(job: FilmstripJob, item: MediaItem) {
  const bridge = getMediaBridge();
  const source = previewProxyCache.resolve(job.projectId, item).blob!;
  // Playback can start partway through a long decode. Keep completed frames
  // and ask for the next timestamp only when the editor is idle again.
  const waitForIdle = async () => {
    while (editorBusy()) {
      if (!current(job)) return false;
      await new Promise<void>(resolve => setTimeout(resolve, 150));
    }
    return !!current(job);
  };
  let thumbs = await bridge.generateThumbnailsForMedia(source, "video", { waitForIdle }).catch(() => []);
  if (thumbs.length < 2 && source !== item.blob) {
    release(thumbs, job.poster);
    if (!(await waitForIdle())) return;
    thumbs = await bridge.generateThumbnailsForMedia(item.blob!, "video", { waitForIdle });
  }
  // Publishing a new media array can restart an active preview.
  const ready = thumbs.length >= 2 && (await waitForIdle());
  const live = ready ? current(job) : undefined;
  if (!live) {
    release(thumbs, job.poster);
    return;
  }
  const { project } = useProjectStore.getState();
  // Preserve the original poster, current bin and any edits made during decoding.
  const filmstripThumbnails = thumbs.map(t => ({ timestamp: t.timestamp, url: t.dataUrl }));
  const items = project.mediaLibrary.items.map(m => m === live ? { ...m, filmstripThumbnails } : m);
  useProjectStore.setState({ project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } });
}

async function drain() {
  try {
    for (const [id, job] of waiting) {
      const item = current(job);
      if (!item) {
        waiting.delete(id);
        continue;
      }
      if (editorBusy()) break;
      // While a smaller preview is being encoded, let other files go first.
      if (previewProxyCache.isPreparing(job.projectId, id, item.blob!)) continue;
      waiting.delete(id);
      await generate(job, item).catch(() => { /* Keep the first picture. */ });
    }
  } finally {
    scheduled = waiting.size > 0;
    if (scheduled) setTimeout(drain, 500);
  }
}

/** Complete large quick imports after the poster and the editing controls are available. */
export function scheduleFilmstrip(projectId: string, item: MediaItem) {
  if (!item.blob || !item.thumbnailUrl) return;
  waiting.set(item.id, { projectId, id: item.id, file: new WeakRef(item.blob), poster: item.thumbnailUrl });
  if (!scheduled) {
    scheduled = true;
    setTimeout(drain, 350);
  }
}
