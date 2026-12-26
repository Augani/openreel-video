import { useEffect, useRef, useState } from "react";
import { Button, cn } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { Target, X } from "@/icons/lucide-compat";
import type { Clip } from "@openreel/core";
import { DEFAULT_AUTO_ZOOM, MAX_ZOOM_POINTS, isAutoZoomKey, type AutoZoomPlan, type ZoomPoint } from "@openreel/core/video/auto-zoom";
import { useProjectStore } from "../../../stores/project-store";
import { useTimelineStore } from "../../../stores/timeline-store";
import { commitAutoZoom, findZoomPoints, readAutoZoom, type ZoomAnalysis } from "../../../services/auto-zoom";
import { PropertySlider } from "./shell/PropertySlider";
import { InspectorToggle } from "./shell/InspectorControls";
import { ZoomFocusPicker } from "./ZoomFocusPicker";

function timeLabel(seconds: number) {
  const ticks = Math.round(seconds * 100);
  return `${Math.floor(ticks / 6000)}:${((ticks % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

export function AutoZoomSection({ clipId }: { clipId: string }) {
  const clip = useProjectStore(s => s.getClip(clipId));
  const fps = useProjectStore(s => s.project.settings.frameRate);
  if (!clip) return null;
  // Discard a pending scan on a source change and refresh controls on undo or redo.
  const key = JSON.stringify([clip.id, clip.mediaId, clip.inPoint, clip.outPoint, clip.duration, clip.speed,
    clip.reversed, clip.speedKeyframes, clip.freezeFrames, clip.transform.crop, clip.metadata?.autoZoom, fps]);
  return <ZoomControls key={key} clip={clip} fps={fps} />;
}

function ZoomControls({ clip, fps }: { clip: Clip; fps: number }) {
  const t = useT();
  const saved = readAutoZoom(clip);
  const applied = clip.keyframes.some(isAutoZoomKey);
  const [plan, setPlan] = useState<AutoZoomPlan>(() => saved ?? DEFAULT_AUTO_ZOOM);
  const [selected, select] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const running = useRef<AbortController | null>(null);
  const analysis = useRef<ZoomAnalysis | null>(null);
  const point = plan.points[selected];
  const scanning = progress !== null;
  const busy = pending || scanning;
  const seek = (target: ZoomPoint) => useTimelineStore.getState().seekTo(clip.startTime + target.time);
  useEffect(() => () => running.current?.abort(), []);

  async function scan() {
    const controller = new AbortController();
    running.current = controller;
    setProgress(0);
    setError("");
    setNotice("");
    try {
      const result = await findZoomPoints(clip.id, controller.signal, setProgress);
      if (controller.signal.aborted) return;
      if (!result.points.length) {
        setNotice(t("No clear changes found. Add a point at the playhead."));
        return;
      }
      analysis.current = result;
      setPlan({ ...plan, points: result.points });
      select(0);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t("Scan failed"));
    } finally {
      if (running.current === controller) {
        running.current = null;
        setProgress(null);
      }
    }
  }

  function add() {
    setNotice("");
    const local = useTimelineStore.getState().playheadPosition - clip.startTime;
    if (local < 0 || local >= clip.duration) {
      setError(t("Move the playhead inside this clip."));
      return;
    }
    const frame = Math.min(Math.ceil(clip.duration * fps - 1e-8) - 1, Math.round(local * fps));
    const found = plan.points.findIndex(p => Math.round(p.time * fps) === frame);
    setError("");
    if (found >= 0) { select(found); return; }
    const crop = clip.transform.crop ?? { x: 0, y: 0, width: 1, height: 1 };
    const next = { time: frame / fps, x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 };
    const points = [...plan.points, next].sort((a, b) => a.time - b.time);
    setPlan({ ...plan, points });
    select(points.indexOf(next));
  }

  function move(next: ZoomPoint) {
    setError("");
    setPlan({ ...plan, points: plan.points.map((p, i) => i === selected ? next : p) });
  }

  function remove(index: number) {
    const points = plan.points.filter((_, i) => i !== index);
    setPlan({ ...plan, points });
    select(Math.max(0, Math.min(selected - Number(index < selected), points.length - 1)));
    if (!points.length) analysis.current = null;
    setError("");
  }

  async function commit(value: AutoZoomPlan | null) {
    setPending(true);
    setError("");
    try {
      await commitAutoZoom(clip.id, value, value ? analysis.current : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Could not apply Auto Zoom."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="min-w-0 space-y-2 text-xs">
      {!point && <p className="text-[11px] leading-relaxed text-fg-3">{t("Find small changes in a screen recording, then review where to zoom. Scanning stays on this device.")}</p>}
      {scanning ? (
        <div className="flex items-center gap-2">
          <progress aria-label={t("Scanning video")} className="h-1.5 min-w-0 flex-1 accent-primary" max={1} value={progress} />
          <span className="text-fg-3 tabular-nums">{Math.round(progress * 100)}%</span>
          <Button type="button" size="sm" variant="outline" onClick={() => running.current?.abort()}>{t("Cancel")}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" className="h-8 grow px-2 text-xs" variant={point ? "outline" : "default"}
            disabled={pending} onClick={() => void scan()}><Target aria-hidden />{t("Find zoom points")}</Button>
          <Button type="button" className="h-8 grow px-2 text-xs" variant="ghost" disabled={pending || plan.points.length >= MAX_ZOOM_POINTS} onClick={add}>
            {t("Add at playhead")}
          </Button>
        </div>
      )}
      {notice && <p role="status" className="text-[11px] text-fg-3">{notice}</p>}
      {point && !scanning && (
        <>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-fg-2">{t("Focus points")}</span>
              <span className="font-mono text-[11px] text-fg-3">{selected + 1} / {plan.points.length}</span>
            </div>
            <div className="flex max-h-[96px] flex-wrap gap-1 overflow-y-auto py-0.5">
              {plan.points.map((p, i) => (
                <div key={i} className={cn("flex items-center rounded-md border", selected === i ? "border-primary/60 bg-primary/10 text-primary" : "border-border text-fg-3")}>
                  <Button type="button" variant="ghost" aria-pressed={i === selected}
                    aria-label={t("Go to zoom at {time}", { time: timeLabel(p.time) })}
                    className="h-6 px-1.5 font-mono text-[11px] text-inherit"
                    onClick={() => { select(i); seek(p); }}>{timeLabel(p.time)}</Button>
                  <Button type="button" variant="ghost" className="h-6 w-5 p-0 text-inherit [&_svg]:size-3"
                    aria-label={t("Remove zoom point at {time}", { time: timeLabel(p.time) })}
                    onClick={() => remove(i)} disabled={pending}><X aria-hidden /></Button>
                </div>
              ))}
            </div>
          </div>
          <ZoomFocusPicker clip={clip} point={point} zoom={plan.zoom} onChange={move} />
          <div className="grid grid-cols-2 gap-4">
            <PropertySlider label={t("Zoom")} ariaLabel={t("Zoom strength")} value={plan.zoom} min={1.1} max={4} step={0.1}
              defaultValue={DEFAULT_AUTO_ZOOM.zoom} formatValue={v => v.toFixed(1) + "×"} onChange={zoom => setPlan({ ...plan, zoom })} />
            <PropertySlider label={t("Duration")} ariaLabel={t("Zoom duration")} value={plan.duration} min={0.6} max={10} step={0.1}
              defaultValue={DEFAULT_AUTO_ZOOM.duration} formatValue={v => v.toFixed(1) + " s"} onChange={duration => setPlan({ ...plan, duration })} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[11px] text-fg-2">
              {t("Smooth motion")}
              <InspectorToggle ariaLabel={t("Smooth motion")} checked={plan.easing === "ease-in-out"}
                onChange={smooth => setPlan({ ...plan, easing: smooth ? "ease-in-out" : "linear" })} />
            </div>
            <Button type="button" className="h-8 grow text-xs" disabled={busy} onClick={() => void commit(plan)}>
              {applied ? t("Update zooms") : t("Apply zooms")}
            </Button>
          </div>
        </>
      )}
      {applied && <Button type="button" variant="outline" className="h-7 w-full text-xs" disabled={busy}
        onClick={() => void commit(null)}>{t("Remove Auto Zoom")}</Button>}
      {error && <p role="alert" className="text-[11px] text-destructive">{t(error)}</p>}
    </div>
  );
}
