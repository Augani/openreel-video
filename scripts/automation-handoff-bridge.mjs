#!/usr/bin/env node
/**
 * OpenReel Automation Handoff Bridge CLI (zero external dependencies)
 *
 * Bridges local automation outputs (MP4 + SRT, or Jianying draft_content.json)
 * to OpenReel Web via HTTP Range streaming + callback submission.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MICROSECONDS_PER_SECOND = 1_000_000;

function parseSrtTimestamp(raw) {
  const match = raw
    .trim()
    .match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!match) return 0;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const ms = Number(match[4].padEnd(3, "0"));
  return hours * 3600 + mins * 60 + secs + ms / 1000;
}

export function parseSrtToSubtitles(srtText) {
  if (!srtText || typeof srtText !== "string") return [];
  const normalized = srtText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const subtitles = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
    if (lines.length < 2) continue;

    const timeLineIdx = lines[0].includes("-->") ? 0 : 1;
    const timeLine = lines[timeLineIdx];
    if (!timeLine || !timeLine.includes("-->")) continue;

    const [rawStart, rawEnd] = timeLine.split("-->").map((part) => part.trim().split(/\s+/)[0] ?? "");
    const startTime = parseSrtTimestamp(rawStart);
    const endTime = Math.max(startTime + 0.1, parseSrtTimestamp(rawEnd));
    const text = lines
      .slice(timeLineIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!text) continue;

    subtitles.push({
      id: `sub-${subtitles.length + 1}`,
      startTime,
      endTime,
      text,
    });
  }
  return subtitles;
}

function inferMediaType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if ([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"].includes(ext)) return "audio";
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"].includes(ext)) return "image";
  return "video";
}

function mimeTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
  };
  return map[ext] ?? "application/octet-stream";
}

export function buildManifestFromMediaAndSrt({
  videoPath,
  audioPath,
  srtText = "",
  title,
  taskId,
  canvas = { width: 1080, height: 1920, frameRate: 30 },
  callbackUrl,
  reviewPoints = [],
  mediaBaseUrl = "./media",
  defaultDuration = 60,
}) {
  const media = [];
  const tracks = [];
  const localMediaFiles = new Map();
  const base = mediaBaseUrl.replace(/\/$/, "");

  if (videoPath) {
    const filename = path.basename(videoPath);
    const mediaId = "m-video-1";
    localMediaFiles.set(filename, path.resolve(videoPath));
    media.push({
      id: mediaId,
      name: filename,
      type: inferMediaType(filename),
      url: `${base}/${encodeURIComponent(filename)}`,
      duration: defaultDuration,
      width: canvas.width,
      height: canvas.height,
      frameRate: canvas.frameRate ?? 30,
    });
    tracks.push({
      id: "v-1",
      name: "主视频轨",
      type: "video",
      clips: [
        {
          id: "clip-v-1",
          mediaId,
          startTime: 0,
          duration: defaultDuration,
          inPoint: 0,
          outPoint: defaultDuration,
          volume: 1,
          speed: 1,
        },
      ],
    });
  }

  if (audioPath) {
    const filename = path.basename(audioPath);
    const mediaId = "m-audio-1";
    localMediaFiles.set(filename, path.resolve(audioPath));
    media.push({
      id: mediaId,
      name: filename,
      type: "audio",
      url: `${base}/${encodeURIComponent(filename)}`,
      duration: defaultDuration,
    });
    tracks.push({
      id: "a-1",
      name: "音频轨",
      type: "audio",
      clips: [
        {
          id: "clip-a-1",
          mediaId,
          startTime: 0,
          duration: defaultDuration,
          inPoint: 0,
          outPoint: defaultDuration,
          volume: 0.35,
          speed: 1,
        },
      ],
    });
  }

  const subtitles = parseSrtToSubtitles(srtText);
  const maxSubEnd = subtitles.reduce((max, s) => Math.max(max, s.endTime), 0);
  if (maxSubEnd > 0) {
    for (const item of media) {
      item.duration = Math.max(item.duration ?? 0, maxSubEnd);
    }
    for (const track of tracks) {
      for (const clip of track.clips) {
        clip.duration = Math.max(clip.duration, maxSubEnd);
        clip.outPoint = Math.max(clip.outPoint ?? 0, maxSubEnd);
      }
    }
  }

  const manifest = {
    schema: "openreel-automation-draft",
    version: 1,
    taskId: taskId || undefined,
    title: title || taskId || "自动化口播草稿",
    canvas,
    callbackUrl: callbackUrl || undefined,
    reviewPoints,
    media,
    tracks,
    subtitles,
  };

  return { manifest, localMediaFiles };
}

export function convertJianyingJsonToManifest(
  draftJson,
  {
    title,
    taskId,
    callbackUrl,
    mediaBaseUrl = "./media",
    draftRootDir = "",
  } = {},
) {
  const materials = draftJson?.materials ?? {};
  const rawMedia = [
    ...(Array.isArray(materials.videos) ? materials.videos : []),
    ...(Array.isArray(materials.audios) ? materials.audios : []),
    ...(Array.isArray(materials.images) ? materials.images : []),
  ];
  const textsById = new Map(
    (Array.isArray(materials.texts) ? materials.texts : []).map((t) => [
      String(t.id ?? ""),
      t,
    ]),
  );

  const base = mediaBaseUrl.replace(/\/$/, "");
  const media = [];
  const mediaById = new Map();
  const localMediaFiles = new Map();

  for (const [idx, item] of rawMedia.entries()) {
    const id = String(item.id ?? `m-${idx + 1}`);
    const rawPath = String(item.path ?? item.material_name ?? "");
    const filename = path.basename(rawPath.replace(/\\/g, "/")) || `${id}.mp4`;
    const type =
      item.type === "photo" || item.type === "image"
        ? "image"
        : String(item.type ?? "").includes("audio")
          ? "audio"
          : inferMediaType(filename);
    const duration = Math.max(0.1, Number(item.duration ?? 0) / MICROSECONDS_PER_SECOND || 5);

    if (rawPath && draftRootDir) {
      const candidate = path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(draftRootDir, rawPath);
      if (fs.existsSync(candidate)) {
        localMediaFiles.set(filename, candidate);
      }
    }

    const mediaEntry = {
      id,
      name: filename,
      type,
      url: `${base}/${encodeURIComponent(filename)}`,
      duration,
      width: Number(item.width) || undefined,
      height: Number(item.height) || undefined,
      frameRate: Number(item.framerate) || undefined,
    };
    media.push(mediaEntry);
    mediaById.set(id, mediaEntry);
  }

  const tracks = [];
  const subtitles = [];

  for (const [trackIndex, rawTrack] of (Array.isArray(draftJson?.tracks) ? draftJson.tracks : []).entries()) {
    const rawType = String(rawTrack.type ?? "").toLowerCase();
    if (rawType === "text") {
      for (const seg of Array.isArray(rawTrack.segments) ? rawTrack.segments : []) {
        const textMat = textsById.get(String(seg.material_id ?? ""));
        let parsedText = "";
        try {
          parsedText = JSON.parse(String(textMat?.content ?? "{}")).text ?? "";
        } catch {
          parsedText = "";
        }
        if (!parsedText.trim()) continue;
        const startTime = Math.max(0, Number(seg.target_timerange?.start ?? 0) / MICROSECONDS_PER_SECOND);
        const duration = Math.max(0.1, Number(seg.target_timerange?.duration ?? 0) / MICROSECONDS_PER_SECOND);
        subtitles.push({
          id: String(seg.id ?? `sub-${subtitles.length + 1}`),
          startTime,
          endTime: startTime + duration,
          text: parsedText.trim(),
        });
      }
      continue;
    }

    if (rawType !== "video" && rawType !== "audio") continue;
    const clips = [];
    for (const [clipIdx, seg] of (Array.isArray(rawTrack.segments) ? rawTrack.segments : []).entries()) {
      const mediaId = String(seg.material_id ?? "");
      if (!mediaById.has(mediaId)) continue;
      const startTime = Math.max(0, Number(seg.target_timerange?.start ?? 0) / MICROSECONDS_PER_SECOND);
      const duration = Math.max(0.01, Number(seg.target_timerange?.duration ?? 0) / MICROSECONDS_PER_SECOND);
      const inPoint = Math.max(0, Number(seg.source_timerange?.start ?? 0) / MICROSECONDS_PER_SECOND);
      const sourceDur = Math.max(duration, Number(seg.source_timerange?.duration ?? 0) / MICROSECONDS_PER_SECOND);
      clips.push({
        id: String(seg.id ?? `clip-${trackIndex + 1}-${clipIdx + 1}`),
        mediaId,
        startTime,
        duration,
        inPoint,
        outPoint: inPoint + sourceDur,
        volume: Number.isFinite(Number(seg.volume)) ? Number(seg.volume) : 1,
        speed: Number.isFinite(Number(seg.speed)) ? Math.max(0.05, Number(seg.speed)) : 1,
      });
    }
    if (clips.length === 0) continue;
    tracks.push({
      id: String(rawTrack.id ?? `track-${trackIndex + 1}`),
      name: String(rawTrack.name ?? (rawType === "audio" ? "音频轨道" : "视频轨道")),
      type: rawType,
      clips,
    });
  }

  const manifest = {
    schema: "openreel-automation-draft",
    version: 1,
    taskId: taskId || undefined,
    title: title || draftJson?.name || taskId || "剪映草稿转换",
    canvas: {
      width: Number(draftJson?.canvas_config?.width) || 1920,
      height: Number(draftJson?.canvas_config?.height) || 1080,
      frameRate: Number(draftJson?.fps) || 30,
    },
    callbackUrl: callbackUrl || undefined,
    reviewPoints: [],
    media,
    tracks,
    subtitles,
  };

  return { manifest, localMediaFiles };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function serveMediaWithRange(req, res, filePath) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const stat = fs.statSync(filePath);
  const contentType = mimeTypeFor(filePath);
  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": contentType,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, {
    "Accept-Ranges": "bytes",
    "Content-Length": stat.size,
    "Content-Type": contentType,
  });
  fs.createReadStream(filePath).pipe(res);
}

async function runCli() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.video && !args.jianying)) {
    console.log(`Usage:
  node scripts/automation-handoff-bridge.mjs --video <file.mp4> [--audio <bgm.mp3>] [--srt <sub.srt>] [--title <title>] [--task-id <id>] [--out <manifest.json>] [--port 8787] [--editor-url http://localhost:5173] [--submit-dir ./handoff-submissions]
  node scripts/automation-handoff-bridge.mjs --jianying <draft_dir_or_draft_content.json> [--out <manifest.json>] [--port 8787]`);
    process.exit(args.help ? 0 : 1);
  }

  const taskId = typeof args["task-id"] === "string" ? args["task-id"] : `task-${Date.now()}`;
  const title = typeof args.title === "string" ? args.title : undefined;
  const port = Number(args.port) || 8787;
  const editorUrl = typeof args["editor-url"] === "string" ? args["editor-url"].replace(/\/$/, "") : "http://localhost:5173";
  const submitDir = path.resolve(typeof args["submit-dir"] === "string" ? args["submit-dir"] : "handoff-submissions");
  const callbackUrl = args.out ? undefined : `http://127.0.0.1:${port}/api/submit`;

  let bundle;
  if (typeof args.jianying === "string") {
    const resolved = path.resolve(args.jianying);
    const jsonPath = fs.statSync(resolved).isDirectory()
      ? path.join(resolved, "draft_content.json")
      : resolved;
    const draftJson = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    bundle = convertJianyingJsonToManifest(draftJson, {
      title,
      taskId,
      callbackUrl,
      draftRootDir: path.dirname(jsonPath),
    });
  } else {
    const srtText = typeof args.srt === "string" ? fs.readFileSync(path.resolve(args.srt), "utf8") : "";
    bundle = buildManifestFromMediaAndSrt({
      videoPath: typeof args.video === "string" ? args.video : undefined,
      audioPath: typeof args.audio === "string" ? args.audio : undefined,
      srtText,
      title,
      taskId,
      callbackUrl,
      canvas: {
        width: Number(args.width) || 1080,
        height: Number(args.height) || 1920,
        frameRate: Number(args.fps) || 30,
      },
    });
  }

  if (typeof args.out === "string") {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(bundle.manifest, null, 2) + "\n", "utf8");
    console.log(`Wrote automation manifest to ${outPath}`);
    return;
  }

  const server = http.createServer((req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (req.method === "GET" && reqUrl.pathname === "/manifest.json") {
      res.writeHead(200, { "Content-Type": "application/json;charset=utf-8" });
      res.end(JSON.stringify(bundle.manifest, null, 2));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname.startsWith("/media/")) {
      const filename = decodeURIComponent(reqUrl.pathname.slice("/media/".length));
      const localPath = bundle.localMediaFiles.get(filename);
      if (!localPath) {
        res.writeHead(404);
        res.end("Media not found");
        return;
      }
      serveMediaWithRange(req, res, localPath);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/submit") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          fs.mkdirSync(submitDir, { recursive: true });
          const outFile = path.join(submitDir, `${taskId}.edited.json`);
          fs.writeFileSync(outFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
          console.log(`[submit] Saved edited draft -> ${outFile} (subtitles=${payload.subtitles?.length ?? 0})`);
          res.writeHead(200, { "Content-Type": "application/json;charset=utf-8" });
          res.end(JSON.stringify({ ok: true, savedTo: outFile }));
        } catch (error) {
          res.writeHead(400, { "Content-Type": "application/json;charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  server.listen(port, "127.0.0.1", () => {
    const manifestUrl = `http://127.0.0.1:${port}/manifest.json`;
    const link = `${editorUrl}/?manifest=${encodeURIComponent(manifestUrl)}&callback=${encodeURIComponent(callbackUrl)}&taskId=${encodeURIComponent(taskId)}`;
    console.log(`Automation Handoff Bridge listening on http://127.0.0.1:${port}`);
    console.log(`Open in OpenReel:\n${link}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runCli();
}
