import type { MediaItem } from "@openreel/core";
import { thumbnailsNeedRefresh } from "@openreel/core/media/interpretation";

export async function generateThumbnailFromBlob(
  blob: Blob,
  type: "video" | "audio" | "image",
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted || !(blob instanceof Blob)) {
    return null;
  }

  if (type === "audio") {
    return null;
  }

  if (type === "image") {
    return URL.createObjectURL(blob);
  }

  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    const src = URL.createObjectURL(blob);
    let cleaned = false;
    // Detach the element before revoking so an in-flight range request is not
    // left fetching a dead blob: URL (ERR_FILE_NOT_FOUND). Runs at most once.
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      video.onsuspend = video.onloadedmetadata = null;
      video.onloadeddata = video.onseeked = video.onerror = null;
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(src);
    };

    const cancel = () => {
      cleanup();
      resolve(null);
    };

    // WebKit can stop after metadata and never fire loadeddata. Request
    // the first frame in that case. Seeking before it arrives can draw black.
    video.onsuspend = video.onloadedmetadata = () => {
      if (video.networkState === video.NETWORK_IDLE && video.readyState === video.HAVE_METADATA) {
        video.preload = "auto";
      }
    };
    video.onloadeddata = () => {
      video.onsuspend = video.onloadedmetadata = null;
      video.currentTime = 0.1;
    };

    video.onseeked = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.min(video.videoWidth, 320);
        canvas.height = Math.min(
          video.videoHeight,
          (320 / video.videoWidth) * video.videoHeight,
        );

        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(
            (thumbBlob) => {
              // JPEG encoding may finish after cancellation or timeout.
              if (cleaned) return;
              cleanup();
              if (thumbBlob) {
                resolve(URL.createObjectURL(thumbBlob));
              } else {
                resolve(null);
              }
            },
            "image/jpeg",
            0.7,
          );
        } else {
          cleanup();
          resolve(null);
        }
      } catch {
        cleanup();
        resolve(null);
      }
    };

    video.onerror = cancel;
    const timeout = setTimeout(cancel, 5000);
    signal?.addEventListener("abort", cancel, { once: true });

    video.src = src;
  });
}

export function createMissingMediaItem(item: MediaItem): MediaItem {
  const droppedThumbnail = item.thumbnailUrl?.startsWith("blob:") ?? false;
  const { thumbnailPixelAspect: _marker, ...rest } = item;
  return {
    ...(droppedThumbnail ? rest : item),
    fileHandle: null,
    blob: null,
    thumbnailUrl: droppedThumbnail
      ? null
      : item.thumbnailUrl,
    waveformData: null,
    filmstripThumbnails: undefined,
    isPlaceholder: true,
  };
}

export async function restoreMediaItem(
  item: MediaItem,
  storedBlob: Blob | undefined,
  deferPoster?: (blob: Blob) => void,
): Promise<MediaItem> {
  const blob =
    storedBlob instanceof Blob
      ? storedBlob
      : item.blob instanceof Blob
        ? item.blob
        : null;

  if (!blob) {
    return createMissingMediaItem(item);
  }

  let thumbnailUrl = item.thumbnailUrl;

  // Autosave recovery can show the timeline as soon as the media is
  // attached. Keep the existing aspect-correction path for interpreted video.
  const missing = !thumbnailUrl || thumbnailUrl.startsWith("blob:");
  const deferred = missing && deferPoster && item.type === "video" && !thumbnailsNeedRefresh(item);
  if (deferred) {
    deferPoster(blob);
    thumbnailUrl = null;
  } else if (missing) {
    try {
      thumbnailUrl = await generateThumbnailFromBlob(blob, item.type);
    } catch (error) {
      console.warn(
        `[MediaRecovery] Failed to regenerate thumbnail for ${item.name}:`,
        error,
      );
      thumbnailUrl = null;
    }
  }

  // A regenerated thumbnail is square: the old marker no longer describes it.
  const { thumbnailPixelAspect: _marker, ...rest } = item;
  const regenerated = deferred || thumbnailUrl !== item.thumbnailUrl;
  return {
    ...(regenerated ? rest : item),
    fileHandle: null,
    blob,
    thumbnailUrl,
    waveformData: null,
    filmstripThumbnails: undefined,
    isPlaceholder: false,
  };
}
