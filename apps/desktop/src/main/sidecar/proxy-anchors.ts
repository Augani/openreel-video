// Add a second, sparse output to the preview job. FFmpeg shares its input
// decoder. Only the MP4 goes to disk. The JPEGs expire with the running job.
const MAX_FRAMES = 150;
const MAX_JPEG = 128 * 1024;
const MAX_HEADER = 256;

export function proxyAnchors(duration: number, send: (time: number, bytes: ArrayBuffer) => void) {
  const stepMs = Math.min(2_147_483_647, Math.max(500, Math.ceil(duration * 1000 / MAX_FRAMES)));
  const args = [
    "-an", "-sn", "-dn",
    "-vf", `fps=1000/${stepMs}:start_time=0:round=up,scale=256:256:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    "-c:v", "mjpeg", "-q:v", "4", "-threads", "1", "-frames:v", String(MAX_FRAMES),
    "-f", "mpjpeg", "pipe:1",
  ];
  let buffer = Buffer.alloc(0);
  let frame = 0;
  // Multipart lengths avoid mistaking arbitrary JPEG bytes for a boundary.
  // Stop emitting on a malformed part, but keep consuming stdout so FFmpeg
  // can finish the primary output even if the originating editor closed.
  const push = (chunk: Buffer) => {
    if (frame >= MAX_FRAMES) return;
    buffer = Buffer.concat([buffer, chunk]);
    while (frame < MAX_FRAMES) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0 && buffer.length <= MAX_HEADER) return;
      const header = headerEnd >= 0 && headerEnd <= MAX_HEADER ? buffer.toString("ascii", 0, headerEnd) : "";
      const size = Number(/\bContent-length: (\d+)$/im.exec(header)?.[1]);
      if (!Number.isInteger(size) || size < 4 || size > MAX_JPEG) break;
      const start = headerEnd + 4;
      const end = start + size;
      if (buffer.length < end) return;
      if (buffer.readUInt16BE(start) !== 0xffd8 || buffer.readUInt16BE(end - 2) !== 0xffd9) break;
      try {
        send(frame * stepMs / 1000, Uint8Array.from(buffer.subarray(start, end)).buffer);
      } catch {
        break;
      }
      frame++;
      buffer = buffer.subarray(end);
    }
    frame = MAX_FRAMES;
    buffer = Buffer.alloc(0);
  };
  return { args, push };
}
