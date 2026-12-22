import type { WebFrameMain } from "electron";
import { z } from "zod";
import { CHANNELS, proxyArgsSchema } from "../../shared/ipc-contract";
import { handle } from "./index";
import { generateProxy } from "./media";

export function registerPreviewProxyIpc(): void {
  // Scope cancellation to the renderer that submitted the job. A second
  // editor can use the same id without receiving frames or stopping this one.
  const jobs = new WeakMap<WebFrameMain, Map<string, AbortController>>();
  handle(CHANNELS.mediaCancelProxy, z.object({ jobId: z.string().uuid() }), ({ jobId }, event) => {
    const frame = event.senderFrame;
    const job = frame && jobs.get(frame)?.get(jobId);
    if (!job || job.signal.aborted) return false;
    job.abort();
    return true;
  });
  handle(CHANNELS.mediaGenerateProxy, proxyArgsSchema, async (args, event) => {
    const { jobId, anchorDuration } = args;
    if (!jobId) return generateProxy(args);
    const frame = event.senderFrame;
    if (!frame) throw new Error("Preview editor closed");
    const active = jobs.get(frame) ?? new Map<string, AbortController>();
    if (active.has(jobId)) throw new Error("Preview job already running");
    const controller = new AbortController();
    active.set(jobId, controller);
    jobs.set(frame, active);
    const stop = () => controller.abort();
    const sender = event.sender;
    sender.once("destroyed", stop);
    sender.once("did-navigate", stop);
    sender.once("render-process-gone", stop);
    try {
      return await generateProxy(args, anchorDuration ? {
        duration: anchorDuration,
        onFrame: (time, jpeg) => {
          if (!controller.signal.aborted) frame.send(CHANNELS.mediaProxyAnchor, { id: jobId, time, jpeg });
        },
        onFragment: args.fragments ? (fragment) => {
          if (!controller.signal.aborted) frame.send(CHANNELS.mediaProxyAnchor, { id: jobId, fragment });
        } : undefined,
      } : undefined, controller.signal);
    } finally {
      sender.removeListener("destroyed", stop);
      sender.removeListener("did-navigate", stop);
      sender.removeListener("render-process-gone", stop);
      active.delete(jobId);
    }
  });
}
