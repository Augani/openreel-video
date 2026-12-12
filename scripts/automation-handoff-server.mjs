#!/usr/bin/env node
/**
 * OpenReel Persistent Multi-Task Automation Handoff Server
 *
 * - Accepts tasks from automation pipelines via POST /api/tasks
 * - Probes media duration/resolution via ffprobe
 * - Generates lightweight 540p proxy MP4s via 5060 NVENC (auto-fallback to libx264)
 * - Serves manifest + Range-streamed proxy/original media to OpenReel Web
 * - Receives edited manifest JSON via POST /api/tasks/:id/submit
 * - Renders final HD MP4 (and optional clean no-subtitle MP4) on 5060 GPU and fires webhook
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  buildManifestFromMediaAndSrt,
  convertJianyingJsonToManifest,
} from "./automation-handoff-bridge.mjs";

const execFileAsync = promisify(execFile);

let cachedEncoder = null;

function formatSrtTime(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function subtitlesToSrt(subtitles) {
  if (!Array.isArray(subtitles) || subtitles.length === 0) return "";
  return subtitles
    .filter((sub) => typeof sub?.text === "string" && sub.text.trim().length > 0)
    .sort((a, b) => Number(a.startTime ?? 0) - Number(b.startTime ?? 0))
    .map((sub, index) => {
      const start = formatSrtTime(sub.startTime);
      const end = formatSrtTime(Math.max(Number(sub.startTime ?? 0) + 0.05, Number(sub.endTime ?? 0)));
      return `${index + 1}\n${start} --> ${end}\n${sub.text.trim()}\n`;
    })
    .join("\n");
}

export async function detectVideoEncoder(preference = "auto") {
  if (preference === "cpu") return "libx264";
  if (cachedEncoder) return cachedEncoder;
  try {
    const { stdout } = await execFileAsync("ffmpeg", ["-hide_banner", "-encoders"], {
      timeout: 10_000,
    });
    cachedEncoder = stdout.includes("h264_nvenc") ? "h264_nvenc" : "libx264";
  } catch {
    cachedEncoder = "libx264";
  }
  return cachedEncoder;
}

export async function probeMediaFile(filePath) {
  const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
  const fallback = {
    duration: 0,
    width: 0,
    height: 0,
    frameRate: 30,
    hasVideo: false,
    hasAudio: false,
    fileSize: stat?.size ?? 0,
  };
  if (!stat) return fallback;
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { timeout: 15_000 },
    );
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const video = streams.find((s) => s.codec_type === "video");
    const audio = streams.find((s) => s.codec_type === "audio");
    let frameRate = 30;
    if (typeof video?.r_frame_rate === "string" && video.r_frame_rate.includes("/")) {
      const [num, den] = video.r_frame_rate.split("/").map(Number);
      if (num > 0 && den > 0) frameRate = Math.round((num / den) * 100) / 100;
    }
    const duration =
      Number(parsed.format?.duration) ||
      Number(video?.duration) ||
      Number(audio?.duration) ||
      0;
    return {
      duration: Number.isFinite(duration) ? duration : 0,
      width: Number(video?.width) || 0,
      height: Number(video?.height) || 0,
      frameRate: frameRate || 30,
      hasVideo: Boolean(video),
      hasAudio: Boolean(audio),
      fileSize: stat.size,
    };
  } catch {
    return fallback;
  }
}

async function runFfmpegWithFallback(buildArgs, preferredEncoder, cwd) {
  const execOpts = { timeout: 600_000, ...(cwd ? { cwd } : {}) };
  try {
    await execFileAsync("ffmpeg", buildArgs(preferredEncoder), execOpts);
    return preferredEncoder;
  } catch (error) {
    if (preferredEncoder === "h264_nvenc") {
      await execFileAsync("ffmpeg", buildArgs("libx264"), execOpts);
      return "libx264";
    }
    throw error;
  }
}

function encoderQualityArgs(encoder, presetMode = "render") {
  if (encoder === "h264_nvenc") {
    return presetMode === "proxy"
      ? ["-c:v", "h264_nvenc", "-preset", "p4", "-b:v", "1200k"]
      : ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "20"];
  }
  return presetMode === "proxy"
    ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "28"]
    : ["-c:v", "libx264", "-preset", "medium", "-crf", "18"];
}

export async function generateProxyVideo(inputPath, outputPath, encoder) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  return runFfmpegWithFallback(
    (enc) => [
      "-y",
      "-i",
      inputPath,
      "-vf",
      "scale='if(gt(iw,ih),-2,min(540,iw))':'if(gt(iw,ih),min(540,ih),-2)'",
      ...encoderQualityArgs(enc, "proxy"),
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    encoder,
  );
}

function buildAtempoChain(speed) {
  const safe = Math.max(0.25, Math.min(4, Number(speed) || 1));
  if (Math.abs(safe - 1) < 0.01) return "";
  if (safe >= 0.5 && safe <= 2.0) return `,atempo=${safe.toFixed(3)}`;
  if (safe > 2.0) return `,atempo=2.0,atempo=${(safe / 2).toFixed(3)}`;
  return `,atempo=0.5,atempo=${(safe / 0.5).toFixed(3)}`;
}

function resolveClipLocalPath(mediaId, mediaList, localMediaMap) {
  const media = mediaList.find((m) => m.id === mediaId);
  if (!media) return null;
  if (localMediaMap[media.name] && fs.existsSync(localMediaMap[media.name])) {
    return localMediaMap[media.name];
  }
  if (localMediaMap[media.id] && fs.existsSync(localMediaMap[media.id])) {
    return localMediaMap[media.id];
  }
  if (media.url && fs.existsSync(media.url)) {
    return media.url;
  }
  return null;
}

export async function renderEditedManifestToMp4({
  manifest,
  localMediaMap,
  outputPath,
  includeSubtitles = true,
  encoder = "libx264",
  workDir,
}) {
  const videoTrack = (manifest.tracks ?? []).find(
    (t) => t.type === "video" && Array.isArray(t.clips) && t.clips.length > 0,
  );
  if (!videoTrack) {
    throw new Error("Edited manifest has no video clips to render.");
  }

  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const mediaList = Array.isArray(manifest.media) ? manifest.media : [];
  const clips = [...videoTrack.clips].sort(
    (a, b) => Number(a.startTime ?? 0) - Number(b.startTime ?? 0),
  );

  const inputPaths = [];
  const inputIndexByPath = new Map();
  const probeCache = new Map();

  const registerInput = async (filePath) => {
    if (inputIndexByPath.has(filePath)) {
      return {
        index: inputIndexByPath.get(filePath),
        probe: probeCache.get(filePath),
      };
    }
    const index = inputPaths.length;
    inputPaths.push(filePath);
    inputIndexByPath.set(filePath, index);
    const probe = await probeMediaFile(filePath);
    probeCache.set(filePath, probe);
    return { index, probe };
  };

  const clipInputs = [];
  for (const clip of clips) {
    const filePath = resolveClipLocalPath(clip.mediaId, mediaList, localMediaMap);
    if (!filePath) {
      throw new Error(`Source media missing on server for clip ${clip.id || clip.mediaId}`);
    }
    const info = await registerInput(filePath);
    clipInputs.push({ clip, ...info });
  }

  const audioTrack = (manifest.tracks ?? []).find(
    (t) =>
      t.type === "audio" &&
      !t.muted &&
      Array.isArray(t.clips) &&
      t.clips.length > 0,
  );
  let musicInput = null;
  if (audioTrack) {
    const musicClip = audioTrack.clips[0];
    const musicPath = resolveClipLocalPath(musicClip.mediaId, mediaList, localMediaMap);
    if (musicPath) {
      const info = await registerInput(musicPath);
      if (info.probe.hasAudio) {
        musicInput = { clip: musicClip, ...info };
      }
    }
  }

  const anyVideoHasAudio = clipInputs.some((c) => c.probe.hasAudio);
  const filters = [];
  const concatPairs = [];
  let totalVideoDuration = 0;

  for (const [i, item] of clipInputs.entries()) {
    const { clip, index } = item;
    const speed = Math.max(0.25, Math.min(4, Number(clip.speed) || 1));
    const inPt = Math.max(0, Number(clip.inPoint) || 0);
    const clipDur = Math.max(0.05, Number(clip.duration) || 1);
    const outPt = Math.max(inPt + 0.05, Number(clip.outPoint) || inPt + clipDur * speed);
    const effectiveDur = (outPt - inPt) / speed;
    totalVideoDuration += effectiveDur;

    filters.push(
      `[${index}:v]trim=start=${inPt.toFixed(3)}:end=${outPt.toFixed(3)},setpts=(PTS-STARTPTS)/${speed.toFixed(4)}[v${i}]`,
    );

    if (anyVideoHasAudio) {
      if (item.probe.hasAudio) {
        const vol = Math.max(0, Number(clip.volume ?? 1));
        filters.push(
          `[${index}:a]atrim=start=${inPt.toFixed(3)}:end=${outPt.toFixed(3)},asetpts=PTS-STARTPTS${buildAtempoChain(speed)},volume=${vol.toFixed(3)}[a${i}]`,
        );
      } else {
        filters.push(
          `anullsrc=channel_layout=stereo:sample_rate=48000:duration=${effectiveDur.toFixed(3)}[a${i}]`,
        );
      }
      concatPairs.push(`[v${i}][a${i}]`);
    } else {
      concatPairs.push(`[v${i}]`);
    }
  }

  let videoOutLabel = "vcat";
  let audioOutLabel = anyVideoHasAudio ? "acat" : null;

  if (anyVideoHasAudio) {
    filters.push(
      `${concatPairs.join("")}concat=n=${clipInputs.length}:v=1:a=1[vcat][acat]`,
    );
  } else {
    filters.push(
      `${concatPairs.join("")}concat=n=${clipInputs.length}:v=1:a=0[vcat]`,
    );
  }

  if (musicInput) {
    const { clip, index } = musicInput;
    const inPt = Math.max(0, Number(clip.inPoint) || 0);
    const maxEnd = Math.min(
      Number(clip.outPoint) || inPt + totalVideoDuration,
      inPt + totalVideoDuration,
    );
    const vol = Math.max(0, Number(clip.volume ?? 0.25));
    filters.push(
      `[${index}:a]atrim=start=${inPt.toFixed(3)}:end=${Math.max(inPt + 0.1, maxEnd).toFixed(3)},asetpts=PTS-STARTPTS,volume=${vol.toFixed(3)}[abgm]`,
    );
    if (audioOutLabel) {
      filters.push(
        `[${audioOutLabel}][abgm]amix=inputs=2:duration=first:dropout_transition=0[amixed]`,
      );
      audioOutLabel = "amixed";
    } else {
      audioOutLabel = "abgm";
    }
  }

  const srtText = includeSubtitles ? subtitlesToSrt(manifest.subtitles) : "";
  if (srtText.trim().length > 0) {
    fs.writeFileSync(path.join(workDir, "subtitles.srt"), srtText, "utf8");
    filters.push(
      `[${videoOutLabel}]subtitles=filename=subtitles.srt:force_style='FontSize=18,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=1'[vsub]`,
    );
    videoOutLabel = "vsub";
  }

  const filterComplex = filters.join(";");
  const inputArgs = inputPaths.flatMap((p) => ["-i", p]);

  const usedEncoder = await runFfmpegWithFallback(
    (enc) => [
      "-y",
      ...inputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      `[${videoOutLabel}]`,
      ...(audioOutLabel ? ["-map", `[${audioOutLabel}]`, "-c:a", "aac", "-b:a", "192k"] : ["-an"]),
      ...encoderQualityArgs(enc, "render"),
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    encoder,
    workDir,
  );

  return { outputPath, encoder: usedEncoder };
}

function getLanIpv4() {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const addr of entries ?? []) {
      if (addr.family === "IPv4" && !addr.internal) {
        return addr.address;
      }
    }
  }
  return "127.0.0.1";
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
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
  };
  return map[ext] ?? "application/octet-stream";
}

function serveMediaWithRange(req, res, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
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

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json;charset=utf-8" });
  res.end(JSON.stringify(data, null, 2));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

export async function createHandoffServer({
  host = "0.0.0.0",
  port = 8787,
  editorUrl,
  publicBaseUrl,
  dataDir = path.resolve("handoff-data"),
  gpu = "auto",
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "tasks.json");
  const encoder = await detectVideoEncoder(gpu);

  const tasks = new Map();
  if (fs.existsSync(dbPath)) {
    try {
      const loaded = JSON.parse(fs.readFileSync(dbPath, "utf8"));
      for (const entry of Array.isArray(loaded) ? loaded : []) {
        if (entry?.taskId) tasks.set(entry.taskId, entry);
      }
    } catch {
      // Ignore corrupt db file on startup and start fresh.
    }
  }

  const persistTasks = () => {
    fs.writeFileSync(dbPath, JSON.stringify([...tasks.values()], null, 2) + "\n", "utf8");
  };

  let resolvedPort = port;
  const resolveBaseUrl = (req) => {
    if (publicBaseUrl) return publicBaseUrl.replace(/\/$/, "");
    const reqHost = req?.headers?.host;
    if (reqHost) return `http://${reqHost}`;
    const lanIp = host === "0.0.0.0" ? getLanIpv4() : host;
    return `http://${lanIp}:${resolvedPort}`;
  };
  const resolveEditorUrl = () => {
    if (editorUrl) return editorUrl.replace(/\/$/, "");
    const lanIp = host === "0.0.0.0" ? getLanIpv4() : host;
    return `http://${lanIp}:5173`;
  };

  const renderTaskInBackground = async (task) => {
    const taskDir = path.join(dataDir, task.taskId);
    const workDir = path.join(taskDir, "render-work");
    const outputVideoPath = path.join(taskDir, "output.mp4");
    const cleanVideoPath = path.join(taskDir, "output.clean.mp4");
    try {
      const mainRes = await renderEditedManifestToMp4({
        manifest: task.editedManifest,
        localMediaMap: task.localMediaMap,
        outputPath: outputVideoPath,
        includeSubtitles: true,
        encoder,
        workDir,
      });
      task.outputVideoPath = mainRes.outputPath;
      task.renderEncoder = mainRes.encoder;

      if (task.renderClean) {
        await renderEditedManifestToMp4({
          manifest: task.editedManifest,
          localMediaMap: task.localMediaMap,
          outputPath: cleanVideoPath,
          includeSubtitles: false,
          encoder: mainRes.encoder,
          workDir,
        });
        task.cleanVideoPath = cleanVideoPath;
      }

      task.status = "rendered";
      task.renderedAt = new Date().toISOString();
      task.renderError = undefined;
      persistTasks();
    } catch (error) {
      task.status = "render_failed";
      task.renderError = error instanceof Error ? error.message : String(error);
      persistTasks();
    }

    if (task.webhookUrl) {
      try {
        await fetch(task.webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(task.webhookToken ? { Authorization: `Bearer ${task.webhookToken}` } : {}),
          },
          body: JSON.stringify({
            taskId: task.taskId,
            status: task.status,
            editedFilePath: task.editedFilePath,
            outputVideoPath: task.outputVideoPath,
            cleanVideoPath: task.cleanVideoPath,
            renderError: task.renderError,
            editedManifest: task.editedManifest,
          }),
        });
      } catch {
        // Webhook failures should not crash the server.
      }
    }
  };

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const baseUrl = resolveBaseUrl(req);
    const url = new URL(req.url ?? "/", baseUrl);
    const pathname = url.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          encoder,
          baseUrl,
          taskCount: tasks.size,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/tasks") {
        sendJson(res, 200, {
          ok: true,
          tasks: [...tasks.values()].map((t) => ({
            taskId: t.taskId,
            title: t.title,
            status: t.status,
            createdAt: t.createdAt,
            submittedAt: t.submittedAt,
            renderedAt: t.renderedAt,
            outputVideoPath: t.outputVideoPath,
            cleanVideoPath: t.cleanVideoPath,
          })),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/tasks") {
        const body = await readJsonBody(req);
        const taskId =
          typeof body.taskId === "string" && body.taskId.trim()
            ? body.taskId.trim().replace(/[^\w.-]+/g, "_")
            : `task-${Date.now()}`;
        const taskDir = path.join(dataDir, taskId);
        fs.mkdirSync(taskDir, { recursive: true });

        const mediaBaseUrl = `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/media`;
        const callbackUrl = `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/submit`;
        let bundle;

        if (body.manifest && typeof body.manifest === "object") {
          bundle = {
            manifest: { ...body.manifest, taskId, callbackUrl },
            localMediaFiles: new Map(Object.entries(body.localMediaMap ?? {})),
          };
        } else if (typeof body.jianyingPath === "string" && body.jianyingPath.trim()) {
          const resolved = path.resolve(body.jianyingPath);
          const jsonPath = fs.statSync(resolved).isDirectory()
            ? path.join(resolved, "draft_content.json")
            : resolved;
          const draftJson = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
          bundle = convertJianyingJsonToManifest(draftJson, {
            title: body.title,
            taskId,
            callbackUrl,
            mediaBaseUrl,
            draftRootDir: path.dirname(jsonPath),
          });
        } else {
          const srtText =
            typeof body.srtText === "string"
              ? body.srtText
              : typeof body.srtPath === "string" && body.srtPath.trim()
                ? fs.readFileSync(path.resolve(body.srtPath), "utf8")
                : "";

          let videoProbe = null;
          if (typeof body.videoPath === "string" && body.videoPath.trim()) {
            videoProbe = await probeMediaFile(path.resolve(body.videoPath));
          }

          const canvas = {
            width: Number(body.width) || videoProbe?.width || 1080,
            height: Number(body.height) || videoProbe?.height || 1920,
            frameRate: Number(body.fps) || videoProbe?.frameRate || 30,
          };

          bundle = buildManifestFromMediaAndSrt({
            videoPath: body.videoPath,
            audioPath: body.audioPath,
            srtText,
            title: body.title,
            taskId,
            canvas,
            callbackUrl,
            reviewPoints: Array.isArray(body.reviewPoints) ? body.reviewPoints : [],
            mediaBaseUrl,
            defaultDuration: videoProbe?.duration > 0 ? videoProbe.duration : 60,
          });
        }

        const localMediaMap = {};
        let proxyGenerated = false;
        for (const [name, localPath] of bundle.localMediaFiles.entries()) {
          localMediaMap[name] = localPath;
        }

        for (const item of bundle.manifest.media ?? []) {
          const localPath = localMediaMap[item.name] || localMediaMap[item.id];
          if (!localPath || !fs.existsSync(localPath)) continue;
          const probed = await probeMediaFile(localPath);
          if (probed.duration > 0) item.duration = probed.duration;
          if (probed.width > 0) item.width = probed.width;
          if (probed.height > 0) item.height = probed.height;
          if (probed.frameRate > 0) item.frameRate = probed.frameRate;
          if (probed.fileSize > 0) item.fileSize = probed.fileSize;

          if (body.generateProxy !== false && item.type === "video") {
            const proxyName = `proxy_${item.name.replace(/\.[^.]+$/, "")}.mp4`;
            const proxyPath = path.join(taskDir, proxyName);
            await generateProxyVideo(localPath, proxyPath, encoder);
            localMediaMap[proxyName] = proxyPath;
            item.proxyUrl = `${mediaBaseUrl}/${encodeURIComponent(proxyName)}`;
            proxyGenerated = true;
          }
        }

        // Sync clip durations to probed video duration when single full-clip placeholder was used.
        if (bundle.manifest.media?.length && bundle.manifest.tracks?.length) {
          const mediaMap = new Map(bundle.manifest.media.map((m) => [m.id, m]));
          for (const track of bundle.manifest.tracks) {
            if (track.clips?.length === 1) {
              const onlyClip = track.clips[0];
              const media = mediaMap.get(onlyClip.mediaId);
              if (media?.duration && onlyClip.inPoint === 0 && Math.abs(onlyClip.duration - 60) < 0.01) {
                onlyClip.duration = media.duration;
                onlyClip.outPoint = media.duration;
              }
            }
          }
        }

        const manifestUrl = `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/manifest.json`;
        const statusUrl = `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}`;
        const editUrl = `${resolveEditorUrl()}/?manifest=${encodeURIComponent(manifestUrl)}&callback=${encodeURIComponent(callbackUrl)}&taskId=${encodeURIComponent(taskId)}`;

        const taskRecord = {
          taskId,
          title: bundle.manifest.title || taskId,
          status: "pending_edit",
          manifest: bundle.manifest,
          localMediaMap,
          autoRender: body.autoRender !== false,
          renderClean: body.renderClean === true,
          webhookUrl: typeof body.webhookUrl === "string" ? body.webhookUrl.trim() : undefined,
          webhookToken: typeof body.webhookToken === "string" ? body.webhookToken.trim() : undefined,
          createdAt: new Date().toISOString(),
        };
        tasks.set(taskId, taskRecord);
        persistTasks();

        sendJson(res, 200, {
          ok: true,
          taskId,
          status: taskRecord.status,
          editUrl,
          manifestUrl,
          callbackUrl,
          statusUrl,
          proxyGenerated,
          encoder,
        });
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(.*))?$/);
      if (taskMatch) {
        const taskId = decodeURIComponent(taskMatch[1]);
        const subRoute = taskMatch[2] ?? "";
        const task = tasks.get(taskId);
        if (!task) {
          sendJson(res, 404, { ok: false, error: `Task ${taskId} not found` });
          return;
        }

        if (req.method === "GET" && subRoute === "") {
          sendJson(res, 200, {
            ok: true,
            taskId: task.taskId,
            title: task.title,
            status: task.status,
            createdAt: task.createdAt,
            submittedAt: task.submittedAt,
            renderedAt: task.renderedAt,
            editedFilePath: task.editedFilePath,
            outputVideoPath: task.outputVideoPath,
            cleanVideoPath: task.cleanVideoPath,
            renderError: task.renderError,
            editedManifest: task.editedManifest,
          });
          return;
        }

        if (req.method === "GET" && subRoute === "manifest.json") {
          sendJson(res, 200, task.manifest);
          return;
        }

        if (req.method === "GET" && subRoute.startsWith("media/")) {
          const filename = decodeURIComponent(subRoute.slice("media/".length));
          serveMediaWithRange(req, res, task.localMediaMap[filename]);
          return;
        }

        if (req.method === "POST" && subRoute === "submit") {
          const editedManifest = await readJsonBody(req);
          const taskDir = path.join(dataDir, taskId);
          fs.mkdirSync(taskDir, { recursive: true });
          const editedFilePath = path.join(taskDir, "edited.json");
          fs.writeFileSync(editedFilePath, JSON.stringify(editedManifest, null, 2) + "\n", "utf8");

          task.editedManifest = editedManifest;
          task.editedFilePath = editedFilePath;
          task.submittedAt = new Date().toISOString();
          task.status = task.autoRender ? "rendering" : "submitted";
          persistTasks();

          const renderPromise = task.autoRender
            ? renderTaskInBackground(task)
            : Promise.resolve();

          if (url.searchParams.get("wait") === "1") {
            await renderPromise;
          } else {
            void renderPromise;
          }

          sendJson(res, 200, {
            ok: true,
            taskId,
            status: task.status,
            editedFilePath,
            outputVideoPath: task.outputVideoPath,
            cleanVideoPath: task.cleanVideoPath,
          });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  await new Promise((resolve) => {
    server.listen(port, host, () => {
      const address = server.address();
      if (address && typeof address === "object") {
        resolvedPort = address.port;
      }
      resolve();
    });
  });

  return {
    server,
    port: resolvedPort,
    encoder,
    baseUrl: resolveBaseUrl(null),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function parseCliArgs(argv) {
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseCliArgs(process.argv.slice(2));
  void createHandoffServer({
    host: typeof args.host === "string" ? args.host : "0.0.0.0",
    port: Number(args.port) || 8787,
    editorUrl: typeof args["editor-url"] === "string" ? args["editor-url"] : undefined,
    publicBaseUrl: typeof args["public-url"] === "string" ? args["public-url"] : undefined,
    dataDir: path.resolve(typeof args["data-dir"] === "string" ? args["data-dir"] : "handoff-data"),
    gpu: typeof args.gpu === "string" ? args.gpu : "auto",
  }).then(({ port, encoder, baseUrl }) => {
    console.log(`OpenReel Automation Handoff Server listening on ${baseUrl} (port=${port}, encoder=${encoder})`);
    console.log(`Create tasks via POST ${baseUrl}/api/tasks`);
  });
}
