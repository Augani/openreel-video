import { useEffect, useRef, useState } from "react";
import { Button } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import type { Clip } from "@openreel/core";
import { zoomViewport, type ZoomPoint } from "@openreel/core/video/auto-zoom";
import { autoZoomGeometry, readZoomFrame } from "../../../services/auto-zoom";
import { useProjectStore } from "../../../stores/project-store";

interface Props {
  clip: Clip;
  point: ZoomPoint;
  zoom: number;
  onChange: (point: ZoomPoint) => void;
}

/** The point stays in uncropped source coordinates, even when the timeline clip is cropped. */
export function ZoomFocusPicker({ clip, point, zoom, onChange }: Props) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(16 / 9);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const { id, inPoint, outPoint, speed, reversed, transform: { crop } } = clip;
  const media = useProjectStore(s => s.getMediaItem(clip.mediaId));
  const settings = useProjectStore(s => s.project.settings);
  const geometry = media && autoZoomGeometry(media, settings);
  const source = media?.blob;
  const { x: left, y: top, width, height } = crop ?? { x: 0, y: 0, width: 1, height: 1 };
  let bounds: string | undefined;
  if (geometry) {
    try {
      bounds = zoomViewport(clip.transform, geometry, point, zoom)
        .map(p => `${p.x * 100} ${p.y * 100}`).join(" L");
    } catch {
      // An old target can be outside a new crop. Keep the picker interactive.
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    const timer = setTimeout(async () => {
      try {
        const frame = await readZoomFrame(id, point.time, controller.signal);
        if (!canvas.current || controller.signal.aborted) return;
        const ctx = canvas.current.getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");
        canvas.current.width = Math.max(1, Math.round(width * frame.width));
        canvas.current.height = Math.max(1, Math.round(height * frame.height));
        ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height),
          -Math.round(left * frame.width), -Math.round(top * frame.height));
        setRatio(canvas.current.width / canvas.current.height);
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("failed");
      }
    }, 70);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, source, inPoint, outPoint, speed, reversed, point.time, top, left, width, height]);
  const px = (point.x - left) / width, py = (point.y - top) / height;
  const move = (x: number, y: number) => onChange({
    time: point.time,
    x: left + Math.min(1, Math.max(0, x)) * width,
    y: top + Math.min(1, Math.max(0, y)) * height,
  });
  const label = t("Choose the zoom target");
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-center overflow-hidden rounded-md border border-border bg-black">
        <Button
          variant="ghost" type="button" aria-label={label}
          title={t("Click the picture or use the arrow keys to move the target.")}
          className="relative h-auto w-full cursor-crosshair overflow-hidden rounded-none border-0 p-0 focus-visible:ring-inset"
          style={{ aspectRatio: String(ratio), maxWidth: 164 * ratio }}
          onClick={e => {
            if (!e.detail) return;
            const r = e.currentTarget.getBoundingClientRect();
            move((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
          }}
          onKeyDown={e => {
            if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const step = e.shiftKey ? 0.05 : 0.01;
            move(px + (e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0),
              py + (e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0));
          }}
        >
          <canvas ref={canvas} className={status === "ready" ? "absolute inset-0 h-full w-full" : "invisible absolute"} aria-hidden />
          {status !== "ready" && <span className="absolute text-xs text-white">{status === "loading" ? t("Loading…") : t("Preview unavailable")}</span>}
          {status === "ready" && bounds && (
            <svg aria-hidden className="pointer-events-none absolute inset-0 text-primary" style={{ width: "100%", height: "100%" }}
              viewBox="0 0 100 100" preserveAspectRatio="none">
              <path d={`M0 0H100V100H0Z M${bounds}Z`} fill="black" fillOpacity=".55" fillRule="evenodd" />
              <path d={`M${bounds}Z`} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
          )}
          <span aria-hidden className="pointer-events-none absolute flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-primary/40 ring-1 ring-black/60"
            style={{ left: `${100 * px}%`, top: `${100 * py}%` }}>
            <span className="h-1.5 w-1.5 rounded-full bg-white shadow" />
          </span>
        </Button>
      </div>
      <div className="flex items-center justify-between gap-1 text-[11px] text-fg-3">
        <span>{t("Click to set focus")}</span>
        <span className="font-mono tabular-nums" aria-live="polite">X {Math.round(px * 100)}% · Y {Math.round(py * 100)}%</span>
      </div>
    </div>
  );
}
