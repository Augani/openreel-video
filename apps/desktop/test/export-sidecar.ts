import { existsSync } from "node:fs";
import path from "node:path";

// Exercise the same input flags and encoders as a packaged export. Homebrew
// FFmpeg 9 rejects input-side -thread_queue_size, which our pinned builds use.
// ffprobe remains a separately installed reader for checking output files.
const slot = process.platform + "-" + process.arch;
const executable = (name: string) => process.platform === "win32" ? name + ".exe" : name;
const bundled = path.resolve(__dirname, "../resources/bin", slot, executable("ffmpeg"));
const required = process.env.OPENREEL_REQUIRE_SIDECAR === "1";
if (required && !existsSync(bundled)) throw new Error("Missing export sidecar " + bundled);

export const exportSidecar = required ? bundled :
  process.env.OPENREEL_FFMPEG_PATH || (existsSync(bundled) ? bundled : undefined);

export function exportProbe(encoder: string | undefined): string | undefined {
  const candidates = [
    process.env.OPENREEL_FFPROBE, process.env.FFPROBE,
    encoder && path.join(path.dirname(encoder), executable("ffprobe")),
    "/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe", "/usr/bin/ffprobe",
  ];
  const probe = candidates.find((file): file is string => Boolean(file && existsSync(file)));
  if (required && !probe) throw new Error("Set FFPROBE to verify sidecar exports");
  return probe;
}
