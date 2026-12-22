/** The video-only fragmented output starts at zero. A nonzero edit list,
 * rotation, or FFmpeg choosing a different stream would make it unsafe to use
 * as a direct replacement for a time in the ordinary, seekable MP4. */
export async function supportsProxyFragments(file: File, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || !/\.(mp4|m4v|mov)$/i.test(file.name)) return false;
  try {
    const { Input, BlobSource, MP4, QTFF } = await import("mediabunny");
    if (signal.aborted) return false;
    const input = new Input({ formats: [MP4, QTFF], source: new BlobSource(file) });
    const close = () => input.dispose();
    signal.addEventListener("abort", close, { once: true });
    try {
      const video = await input.getVideoTracks();
      if (video.length !== 1 || video[0].rotation !== 0 ||
          (video[0].codec !== "avc" && video[0].codec !== "hevc")) return false;
      return (await input.getAudioTracks()).length <= 1 && (await video[0].getFirstTimestamp()) === 0 && !signal.aborted;
    } finally {
      signal.removeEventListener("abort", close);
      if (!signal.aborted) close();
    }
  } catch {
    // Unrecognized containers and native-only codecs keep the regular proxy.
    return false;
  }
}
