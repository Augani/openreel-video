import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTimelineClipPin } from "./useTimelineClipPin";
import { protectedDurations, type GraphicInstance, type Track } from "@openreel/core";
import { useT } from "@openreel/i18n/react";
import { Link2 } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@openreel/ui";
import { calculateSnap } from "./utils";
import { useProjectStore } from "../../../stores/project-store";
import { useTimelineStore } from "../../../stores/timeline-store";
import { useUIStore } from "../../../stores/ui-store";
import {
  moveGraphicCommand,
  resizeGraphicCommand,
  ungroupGraphicCommand,
} from "../../../services/graphic-commands";
import {
  detachLinkedCompositionCommand,
  openLinkedCompositionWindow,
  replaceSelectionWithLinkedComposition,
} from "../../../services/linked-comp-commands";
import { renderAndReplaceCommand } from "../../../services/linked-comp-render";

interface GraphicClipComponentProps {
  instance: GraphicInstance;
  /** Member clip id that stands for the whole graphic in selection and in e2e. */
  anchorId: string;
  pixelsPerSecond: number;
  isSelected: boolean;
  onSelect: (clipId: string, addToSelection: boolean) => void;
  allTracks: Track[];
}

type Gesture =
  | { kind: "move"; originX: number; startTime: number }
  | { kind: "left" | "right"; originX: number; startTime: number; duration: number };

/**
 * One bar for a whole graphic (Essential Graphics). Its member text/shape/svg
 * layers are hidden from the lane; moving and trimming the bar goes through the
 * graphic commands, so the layers are regenerated and the intro/outro animation
 * (anchored to the clip ends) is preserved when the bar is stretched.
 */
const GraphicClipComponentImpl: React.FC<GraphicClipComponentProps> = ({
  instance,
  anchorId,
  pixelsPerSecond,
  isSelected,
  onSelect,
  allTracks,
}) => {
  const t = useT();
  const locked = allTracks.find((track) => track.id === instance.trackId)?.locked ?? false;
  const snapSettings = useUIStore((state) => state.snapSettings);
  const [live, setLive] = useState<{ startTime: number; duration: number } | null>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useTimelineClipPin(instance.id, gesture !== null || menuOpen);
  // Mouseup can follow a move before React paints the new position.
  const liveRef = useRef(live);
  const { intro, outro, minDuration } = protectedDurations(instance.template);

  const startTime = live?.startTime ?? instance.startTime;
  const duration = live?.duration ?? instance.duration;
  const left = startTime * pixelsPerSecond;
  const width = duration * pixelsPerSecond;

  const begin = (event: React.MouseEvent, next: Gesture) => {
    if (locked || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    liveRef.current = null;
    setLive(null);
    setGesture(next);
    onSelect(anchorId, event.shiftKey || event.metaKey || event.ctrlKey);
  };

  const snapTime = useCallback(
    (raw: number, spanDuration: number): number => {
      const result = calculateSnap(
        Math.max(0, raw),
        instance.id,
        useProjectStore.getState().project.timeline.tracks,
        useTimelineStore.getState().playheadPosition,
        { ...snapSettings, snapToPlayhead: true },
        pixelsPerSecond,
        spanDuration,
      );
      return result.time;
    },
    [instance.id, pixelsPerSecond, snapSettings],
  );

  useLayoutEffect(() => {
    if (!gesture) return;
    const current = gesture;
    const { style } = document.body;
    const { cursor, userSelect } = style;
    style.userSelect = "none";
    if (current.kind !== "move") style.cursor = "ew-resize";
    const preview = (startTime: number, duration: number) => {
      liveRef.current = { startTime, duration };
      setLive(liveRef.current);
    };
    const onMove = (event: MouseEvent) => {
      const dx = event.clientX - current.originX;
      if (!liveRef.current && Math.abs(dx) < 3) return;
      const dt = dx / pixelsPerSecond;
      if (current.kind === "move") {
        const next = snapTime(current.startTime + dt, instance.duration);
        preview(next, instance.duration);
      } else if (current.kind === "left") {
        const end = current.startTime + current.duration;
        const next = Math.min(snapTime(current.startTime + dt, current.duration), end - minDuration);
        preview(Math.max(0, next), end - Math.max(0, next));
      } else {
        const end = snapTime(current.startTime + current.duration + dt, current.duration);
        preview(current.startTime, Math.max(minDuration, end - current.startTime));
      }
    };
    const cancel = () => {
      liveRef.current = null;
      setGesture(null);
      setLive(null);
    };
    const onUp = () => {
      setGesture(null);
      const result = liveRef.current;
      if (!result) return;
      void (async () => {
        if (current.kind === "move") await moveGraphicCommand(instance.id, { startTime: result.startTime });
        else await resizeGraphicCommand(instance.id, { startTime: result.startTime, duration: result.duration });
        if (liveRef.current === result) setLive(null);
      })();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      style.cursor = cursor;
      style.userSelect = userSelect;
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [gesture, instance.id, instance.duration, minDuration, pixelsPerSecond, snapTime]);

  const introWidth = Math.min(width / 2, intro * pixelsPerSecond);
  const outroWidth = Math.min(width / 2, outro * pixelsPerSecond);
  const interacting = live !== null;

  const linkedId = instance.linkedCompositionId;
  const bar = (
    <div
      role="button"
      tabIndex={0}
      aria-label={t("Select graphic {name}", { name: instance.name })}
      data-linked-composition={linkedId}
      onDoubleClick={linkedId ? () => { void openLinkedCompositionWindow(linkedId); } : undefined}
      aria-pressed={isSelected}
      data-timeline-clip
      data-timeline-item-id={anchorId}
      data-clip-kind="graphic"
      data-graphic-id={instance.id}
      data-locked={locked}
      data-timeline-interacting={interacting}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => begin(event, { kind: "move", originX: event.clientX, startTime: instance.startTime })}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        onSelect(anchorId, event.shiftKey || event.metaKey || event.ctrlKey);
      }}
      className={`absolute top-1 bottom-1 rounded-[4px] overflow-hidden cursor-grab group border ${
        isSelected ? "ring-1 ring-accent border-accent z-10" : "border-sky-400/50 hover:border-sky-300/70 hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-white/30"
      }`}
      style={{
        backgroundColor: "color-mix(in srgb, #0ea5e9 38%, var(--bg-2, #1b1b1d))",
        transform: `translateX(${left}px)`,
        width: `max(1px, calc(${Math.max(width, 40)}px - var(--timeline-clip-inset, 0px) * 2))`,
        marginLeft: "var(--timeline-clip-inset, 0px)",
        willChange: interacting ? "transform, width" : "auto",
      }}
    >
      {introWidth > 2 && (
        <div
          aria-hidden="true"
          data-graphic-intro
          className="absolute left-0 top-0 bottom-0 pointer-events-none"
          style={{ width: introWidth, background: "linear-gradient(90deg, rgba(255,255,255,0.28), rgba(255,255,255,0))" }}
        />
      )}
      {outroWidth > 2 && (
        <div
          aria-hidden="true"
          data-graphic-outro
          className="absolute right-0 top-0 bottom-0 pointer-events-none"
          style={{ width: outroWidth, background: "linear-gradient(270deg, rgba(255,255,255,0.28), rgba(255,255,255,0))" }}
        />
      )}
      {(["left", "right"] as const).map((edge) => (
        <div
          key={edge}
          data-timeline-trim={edge}
          aria-label={edge === "left" ? t("Trim start") : t("Trim end")}
          onMouseDown={(event) =>
            begin(event, { kind: edge, originX: event.clientX, startTime: instance.startTime, duration: instance.duration })
          }
          className={`absolute ${edge === "left" ? "left-0" : "right-0"} top-0 bottom-0 w-2 cursor-ew-resize z-20 transition-opacity ${
            isSelected ? "opacity-100 bg-accent" : "opacity-0 group-hover:opacity-100 hover:bg-accent/50"
          }`}
        />
      ))}
      <div className="relative w-full h-full flex items-center gap-1 px-3 pointer-events-none">
        {linkedId && <Link2 size={10} aria-label={t("Linked composition")} className="shrink-0 text-fg" />}
        <span className="text-[10px] font-semibold text-fg truncate">{instance.name}</span>
      </div>
    </div>
  );
  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>{bar}</ContextMenuTrigger>
      <ContextMenuContent className="w-[230px] [&_[role=menuitem]]:text-xs" data-testid="graphic-bar-menu">
        {linkedId ? (
          <>
            <ContextMenuItem data-testid="menu-open-linked" onSelect={() => { void openLinkedCompositionWindow(linkedId); }}>{t("Open Linked Composition")}</ContextMenuItem>
            <ContextMenuItem data-testid="menu-render-replace" onSelect={() => { void renderAndReplaceCommand(instance.id); }}>{t("Render and Replace")}</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => { void detachLinkedCompositionCommand(instance.id); }}>{t("Unlink from Composition")}</ContextMenuItem>
          </>
        ) : (
          <ContextMenuItem
            data-testid="menu-replace-linked"
            onSelect={() => {
              onSelect(anchorId, false);
              void replaceSelectionWithLinkedComposition(instance.name);
            }}
          >
            {t("Replace with Linked Composition")}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => { void ungroupGraphicCommand(instance.id); }}>{t("Ungroup Layers")}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
};

export const GraphicClipComponent = React.memo(GraphicClipComponentImpl);
