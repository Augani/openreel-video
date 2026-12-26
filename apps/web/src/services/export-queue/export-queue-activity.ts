import type { ExportFrameSource, Project } from "@openreel/core";

/**
 * Tiny shared flag: true while the export queue is encoding a job. Kept apart
 * from the queue store so low-level services (render cache) can ask without
 * importing the store and its dependencies.
 */
let running = false;

export const isExportQueueRunning = (): boolean => running;

// MCP and the in-app agent can export directly without starting the queue or
// opening the dialog. Only the first start and the last finish affect previews.
let agentExports = 0;
const listeners = new Set<() => void>();
export const isExportActive = (): boolean => running || agentExports > 0;

export function subscribeExportActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyIfChanged(wasActive: boolean): void {
  if (wasActive !== isExportActive()) {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        // A preview observer must never leave an export marked busy.
        console.warn("Export activity listener failed", error);
      }
    }
  }
}

export function setExportQueueRunning(value: boolean): void {
  const wasActive = isExportActive();
  running = value;
  notifyIfChanged(wasActive);
}

export function beginAgentExport(): () => void {
  const wasActive = isExportActive();
  agentExports++;
  notifyIfChanged(wasActive);
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    agentExports--;
    notifyIfChanged(true);
  };
}

/** "Use previews" preference shared by the Export dialog, direct exports and queued jobs. */
let usePreviews = true;
export const getUseExportPreviews = (): boolean => usePreviews;
export const setUseExportPreviews = (value: boolean): void => {
  usePreviews = value;
};

export type ExportFrameSourceProvider = (
  project: Project,
  settings: { width: number; height: number; frameRate: number; upscaling?: { enabled?: boolean } },
) => ExportFrameSource | null;

let frameSourceProvider: ExportFrameSourceProvider | null = null;

/** The render cache service registers itself here so exports can reuse its frames. */
export const registerExportFrameSourceProvider = (provider: ExportFrameSourceProvider): void => {
  frameSourceProvider = provider;
};

/** Cached preview frames an export of `project` may reuse, or null. */
export const createExportFrameSource = (
  project: Project,
  settings: Parameters<ExportFrameSourceProvider>[1],
): ExportFrameSource | null => frameSourceProvider?.(project, settings) ?? null;
