import type { MediaItem } from "@openreel/core";
import { thumbnailSizeFor } from "@openreel/core/media/interpretation";
import { createThumbnailVideo, type ThumbnailBuffering } from "./thumbnail-video";

export async function generateThumbnailFromBlob(
  blob: Blob,
  type: "video" | "audio" | "image",
  signal?: AbortSignal,
  pixelAspect = 1,
  batch?: { releaseDecoder: () => void; buffering: ThumbnailBuffering },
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
    const video = createThumbnailVideo(blob, batch?.buffering);

    const src = URL.createObjectURL(blob);
    let detached = false;
    // Detach the element before revoking so an in-flight range request is not
    // left fetching a dead blob: URL (ERR_FILE_NOT_FOUND). Runs at most once.
    const detach = () => {
      if (detached) return;
      detached = true;
      video.onsuspend = video.onloadedmetadata = null;
      video.onloadeddata = video.onseeked = video.onerror = null;
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(src);
      batch?.releaseDecoder();
    };

    let settled = false;
    const finish = (poster: Blob | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      detach();
      try {
        resolve(poster ? URL.createObjectURL(poster) : null);
      } catch {
        resolve(null);
      }
    };
    const cancel = () => finish(null);

    video.onloadeddata = () => {
      video.onsuspend = video.onloadedmetadata = null;
      video.currentTime = 0.1;
    };

    video.onseeked = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.min(video.videoWidth, 320);
        canvas.height = Math.abs(pixelAspect - 1) > 1e-6
          ? thumbnailSizeFor(video.videoWidth, video.videoHeight, pixelAspect, canvas.width).height
          : Math.min(video.videoHeight, (320 / video.videoWidth) * video.videoHeight);

        const ctx = canvas.getContext("2d");
        if (!ctx) return cancel();
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        // The canvas owns the pixels now. Keep the timeout and abort
        // listener until encoding finishes, but let another video seek.
        detach();
        canvas.toBlob(finish, "image/jpeg", 0.7);
      } catch {
        cancel();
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

  // Recover the edit before decoding posters. Interpreted footage gets
  // its poster from the same pass that builds the display-aspect filmstrip.
  const missing = !thumbnailUrl || thumbnailUrl.startsWith("blob:");
  const deferred = missing && deferPoster && item.type === "video";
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

  // The old pixel aspect only describes the original, persisted thumbnail.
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
