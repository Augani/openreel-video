import { useEffect, useMemo, useState } from "react";
import type { Subtitle } from "@openreel/core";
import { Button, Input } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { translateNow } from "@openreel/i18n/translate";
import { Check, Download, Scissors, Send, Trash2, X } from "@/icons/lucide-compat";
import { getPlaybackBridge } from "../../bridges/playback-bridge";
import {
  deliverAutomationDraft,
  downloadAutomationDraftJson,
} from "../../services/automation-draft-manifest";
import {
  batchReplaceSubtitleText,
  deleteSubtitleAndCutSegment,
} from "../../services/automation-refine";
import { useAutomationHandoffStore } from "../../stores/automation-handoff-store";
import { toast } from "../../stores/notification-store";
import { useProjectStore } from "../../stores/project-store";

function formatTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function SubtitleRefineRow({
  subtitle,
  onSeek,
}: {
  subtitle: Subtitle;
  onSeek: (time: number) => void;
}) {
  const t = useT();
  const [draftText, setDraftText] = useState(subtitle.text);
  const [cutting, setCutting] = useState(false);

  useEffect(() => {
    setDraftText(subtitle.text);
  }, [subtitle.text]);

  const commitText = () => {
    const trimmed = draftText.trim();
    if (!trimmed || trimmed === subtitle.text) {
      setDraftText(subtitle.text);
      return;
    }
    useProjectStore.getState().updateSubtitle(subtitle.id, { text: trimmed });
  };

  const handleCutSentence = async () => {
    if (cutting) return;
    setCutting(true);
    try {
      await deleteSubtitleAndCutSegment(subtitle.id);
      toast.success(translateNow("Sentence cut from timeline"));
    } finally {
      setCutting(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-bg-2/70 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onSeek(subtitle.startTime)}
          className="font-mono text-[11px] text-accent hover:underline"
        >
          {formatTimestamp(subtitle.startTime)} – {formatTimestamp(subtitle.endTime)}
        </button>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("Delete subtitle")}
            title={t("Delete subtitle")}
            onClick={() => useProjectStore.getState().removeSubtitle(subtitle.id)}
            className="h-6 px-2 text-[11px] text-fg-2 hover:text-fg"
          >
            <Trash2 size={12} aria-hidden />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={cutting}
            onClick={() => void handleCutSentence()}
            className="h-6 gap-1 px-2 text-[11px]"
          >
            <Scissors size={11} aria-hidden />
            {t("Cut sentence")}
          </Button>
        </div>
      </div>
      <Input
        aria-label={`${formatTimestamp(subtitle.startTime)} ${subtitle.text}`}
        value={draftText}
        onChange={(e) => setDraftText(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          }
        }}
        className="h-8 bg-bg text-xs"
      />
    </div>
  );
}

export function AutomationRefinePanel() {
  const t = useT();
  const session = useAutomationHandoffStore((s) => s.session);
  const refinePanelOpen = useAutomationHandoffStore((s) => s.refinePanelOpen);
  const setRefinePanelOpen = useAutomationHandoffStore((s) => s.setRefinePanelOpen);
  const toggleReviewPoint = useAutomationHandoffStore((s) => s.toggleReviewPoint);
  const project = useProjectStore((s) => s.project);

  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const sortedSubtitles = useMemo(
    () => [...project.timeline.subtitles].sort((a, b) => a.startTime - b.startTime),
    [project.timeline.subtitles],
  );

  if (!refinePanelOpen || !session || session.projectId !== project.id) {
    return null;
  }

  const handleSeek = (time: number) => {
    void getPlaybackBridge().seek(Math.max(0, time));
  };

  const handleBatchReplace = () => {
    const count = batchReplaceSubtitleText(findText, replaceText);
    if (count > 0) {
      toast.success(
        translateNow("Replaced {count} subtitles", { count: String(count) }),
      );
    } else {
      toast.info(translateNow("No matching subtitles found"));
    }
  };

  const handleDeliver = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await deliverAutomationDraft(
        useProjectStore.getState().getFullProject(),
        session,
      );
      if (result.mode === "callback") {
        toast.success(translateNow("Draft delivered"));
      } else {
        toast.success(translateNow("Draft downloaded"), result.filename);
      }
    } catch (error) {
      toast.error(
        translateNow("Could not deliver draft"),
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownload = (includeSubtitles: boolean) => {
    const result = downloadAutomationDraftJson(
      useProjectStore.getState().getFullProject(),
      session,
      { includeSubtitles },
    );
    toast.success(translateNow("Draft downloaded"), result.filename);
  };

  return (
    <aside
      role="dialog"
      aria-label={t("Quick refine")}
      data-testid="automation-refine-panel"
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-border bg-bg-1 text-fg shadow-2xl"
    >
      <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-sm font-semibold">{t("Quick refine")}</h2>
          <span className="truncate rounded bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent">
            {session.taskId || t("Automation draft")}
          </span>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("Close")}
          onClick={() => setRefinePanelOpen(false)}
          className="h-7 w-7"
        >
          <X size={14} aria-hidden />
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        {session.reviewPoints.length > 0 ? (
          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-fg-3">
              {t("Review points")} ({session.reviewPoints.length})
            </h3>
            <div className="space-y-1.5">
              {session.reviewPoints.map((point) => (
                <div
                  key={point.id}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                    point.resolved
                      ? "border-border bg-bg-2/40 text-fg-3 line-through"
                      : point.severity === "warning"
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                        : "border-border bg-bg-2 text-fg"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSeek(point.time)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="font-medium">
                      <span className="mr-1.5 font-mono text-accent">
                        {formatTimestamp(point.time)}
                      </span>
                      {point.label}
                    </div>
                    {point.reason ? (
                      <div className="truncate text-[11px] text-fg-3">
                        {point.reason}
                      </div>
                    ) : null}
                  </button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={point.label}
                    aria-pressed={Boolean(point.resolved)}
                    onClick={() => toggleReviewPoint(point.id)}
                    className="h-6 w-6 shrink-0"
                  >
                    <Check size={12} aria-hidden />
                  </Button>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className="space-y-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-fg-3">
            {t("Subtitles")} ({sortedSubtitles.length})
          </h3>
          <div className="flex items-center gap-1.5">
            <Input
              aria-label={t("Find text")}
              placeholder={t("Find text")}
              value={findText}
              onChange={(e) => setFindText(e.target.value)}
              className="h-8 bg-bg text-xs"
            />
            <Input
              aria-label={t("Replace with")}
              placeholder={t("Replace with")}
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              className="h-8 bg-bg text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!findText}
              onClick={handleBatchReplace}
              className="h-8 shrink-0 px-2.5 text-xs"
            >
              {t("Replace all")}
            </Button>
          </div>

          {sortedSubtitles.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-fg-3">
              {t("No subtitles in this draft.")}
            </p>
          ) : (
            <div className="space-y-2">
              {sortedSubtitles.map((sub) => (
                <SubtitleRefineRow
                  key={sub.id}
                  subtitle={sub}
                  onSeek={handleSeek}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-bg-1 px-4 py-3">
        {session.callbackUrl ? (
          <Button
            type="button"
            size="sm"
            disabled={submitting}
            onClick={() => void handleDeliver()}
            className="h-8 gap-1.5 px-3 text-xs"
          >
            <Send size={12} aria-hidden />
            {submitting ? t("Submitting…") : t("Submit edited draft")}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => handleDownload(true)}
          className="h-8 gap-1.5 px-2.5 text-xs"
        >
          <Download size={12} aria-hidden />
          {t("Download draft JSON")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => handleDownload(false)}
          className="h-8 gap-1.5 px-2.5 text-xs"
        >
          <Download size={12} aria-hidden />
          {t("Clean draft (no subtitles)")}
        </Button>
      </footer>
    </aside>
  );
}
