import path from "node:path";

// This is a short-lived, video-only view of the encoder's output. The complete
// proxy is still a normal seekable MP4 with audio, built by the same encoder.
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PARTS = 180;
const ORDER = ["ftyp", "moov", "moof", "mdat"];

/** Emit only complete fragments. A truncated last frame can look like a
 * successful seek to the end of the file. Never forward partial boxes. */
export function collectProxyFragments(send: (part: ArrayBuffer) => void) {
  let remaining = MAX_BYTES;
  let count = 0;
  let next = 0;
  const header = Buffer.alloc(8);
  let box = header;
  let used = 0;
  const group: Buffer[] = [];

  function stop(): false {
    remaining = 0;
    group.length = 0;
    box = header;
    return false;
  }
  return (data: Buffer): boolean => {
    let offset = 0;
    while (remaining && offset < data.length) {
      const copied = data.copy(box, used, offset);
      offset += copied;
      used += copied;
      if (used < box.length) return true;
      if (box === header) {
        const size = header.readUInt32BE(0);
        if (size <= 8 || size > remaining || header.toString("latin1", 4) !== ORDER[next]) return stop();
        box = Buffer.allocUnsafe(size);
        header.copy(box);
        continue;
      }
      remaining -= box.length;
      group.push(box);
      used = 0;
      box = header;
      if (++next !== ORDER.length) {
        if (remaining <= 8) return stop();
        continue;
      }
      next = 2;
      // No Buffer pool, partial packet or unrelated bytes may cross IPC.
      const part = new Uint8Array(group.reduce((size, bytes) => size + bytes.length, 0));
      let cursor = 0;
      for (const bytes of group) {
        part.set(bytes, cursor);
        cursor += bytes.length;
      }
      group.length = 0;
      try {
        send(part.buffer);
      } catch {
        return stop();
      }
      if (++count >= MAX_PARTS || remaining <= 8) return stop();
    }
    return remaining > 0;
  };
}

export function proxyFragments(srcPath: string, outPath: string, send: (part: ArrayBuffer) => void) {
  // Only allow our generated basename in FFmpeg's tee syntax. Neither the
  // user-selected input path nor the temp directory is a filter expression.
  const name = path.basename(outPath);
  if (process.platform === "win32" || !path.isAbsolute(srcPath) || !path.isAbsolute(outPath) ||
      !/^openreel-[a-f0-9-]{36}\.mp4$/.test(name)) return undefined;
  return {
    cwd: path.dirname(outPath),
    push: collectProxyFragments(send),
    output: `[f=mp4:movflags=+faststart]${name}|` +
      "[select=v:f=mp4:movflags=+frag_keyframe+empty_moov+default_base_moof+negative_cts_offsets+skip_trailer:flush_packets=1:onfail=ignore]pipe:3",
  };
}
