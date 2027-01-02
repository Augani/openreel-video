// At most two local sources opt in at a time during recovery, up to 16 MiB together.
const SMALL_VIDEO_BYTES = 8 * 1024 * 1024;
export interface ThumbnailBuffering {
  preloadSmallFiles: boolean;
}

/** Wait for loadeddata before the first seek. Seeking from metadata
 * alone can block drawImage for a second and return black in WebKit. */
export function createThumbnailVideo(blob: Blob, buffering?: ThumbnailBuffering): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const small = blob.size <= SMALL_VIDEO_BYTES;
  video.preload = small && buffering?.preloadSmallFiles ? "auto" : "metadata";
  video.onsuspend = video.onloadedmetadata = () => {
    // Only request more data if the browser stops before the first frame.
    if (video.preload === "metadata" && video.networkState === video.NETWORK_IDLE &&
        video.readyState === video.HAVE_METADATA) {
      video.preload = "auto";
      // Some engines stop at metadata for every local video. Avoid that
      // stop and restart on the remaining small files in this batch.
      if (small && buffering) buffering.preloadSmallFiles = true;
    }
  };
  return video;
}
