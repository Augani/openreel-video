/** Wait for loadeddata before the first seek. Seeking from metadata
 * alone can block drawImage for a second and return black in WebKit. */
export function createThumbnailVideo(): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.onsuspend = video.onloadedmetadata = () => {
    // Only request more data if the browser stops before the first frame.
    if (video.preload === "metadata" && video.networkState === video.NETWORK_IDLE &&
        video.readyState === video.HAVE_METADATA) {
      video.preload = "auto";
    }
  };
  return video;
}
