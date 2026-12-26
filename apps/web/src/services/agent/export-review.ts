import {
  checkExportRequest,
  parseExportRequest,
  resolveFormatAndCodec,
} from "@openreel/agent/export-options";
import type { Project } from "@openreel/core";
import { buildVideoExportSettings, loadExportCatalog } from "./export-options";

const PAGE_SIZE = 12;

/** Only expose video presets and controls the user can review locally. */
export async function exportReviewOptions(project: Project, offset: number) {
  if (!Number.isInteger(offset)) throw new Error("Preset offset must be a whole number");
  const catalog = await loadExportCatalog(project);
  const video = catalog.presets.filter((preset) => preset.kind === "video");
  const end = offset + PAGE_SIZE;
  return {
    platform: catalog.platform,
    colorManaged: catalog.colorManaged,
    formats: catalog.formats,
    resolutions: catalog.resolutions,
    frameRates: catalog.frameRates,
    hdr: catalog.hdr,
    presets: video.slice(offset, end).map(({ id, label, kind, format, codec, width, height, frameRate, bitrateKbps }) =>
      ({ id, label: label.slice(0, 100), kind, format, codec, width, height, frameRate, bitrateKbps })),
    total: video.length,
    ...(end < video.length ? { nextOffset: end } : {}),
  };
}

export async function prepareExportReview(project: Project, args: Record<string, unknown>) {
  // The default quality mode can ignore an explicit target on desktop.
  const parsed = parseExportRequest(args.bitrateKbps !== undefined && args.bitrateMode === undefined
    ? { ...args, bitrateMode: "vbr1" }
    : args);
  if (!parsed.ok) throw new Error(parsed.issue.message);
  const catalog = await loadExportCatalog(project);
  const request = parsed.value;
  const issue = checkExportRequest(request, catalog);
  if (issue) throw new Error(issue.message + " " + issue.hint);
  if (catalog.platform === "web" && args.maxBitrateKbps !== undefined && request.bitrateMode !== "cbr") {
    throw new Error("A peak bitrate cap needs desktop. On web use bitrateKbps alone or bitrateMode cbr.");
  }

  const { settings } = buildVideoExportSettings(
    { ...request, ...resolveFormatAndCodec(request, catalog) },
    project.settings,
    project.timeline.duration,
  );
  return settings;
}
