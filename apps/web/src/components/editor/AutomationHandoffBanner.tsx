import { useState } from "react";
import { Button } from "@openreel/ui";
import { useT } from "@openreel/i18n/react";
import { translateNow } from "@openreel/i18n/translate";
import { Check, Download, ListChecks, Send, X } from "@/icons/lucide-compat";
import { getPlaybackBridge } from "../../bridges/playback-bridge";
import { usePhoneEditor } from "../../hooks/usePhoneEditor";
import {
  deliverAutomationDraft,
  downloadAutomationDraftJson,
} from "../../services/automation-draft-manifest";
import { useAutomationHandoffStore } from "../../stores/automation-handoff-store";
import { toast } from "../../stores/notification-store";
import { useProjectStore } from "../../stores/project-store";
import { AutomationRefinePanel } from "./AutomationRefinePanel";

function formatReviewTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function AutomationHandoffBanner() {
  const t = useT();
  const phone = usePhoneEditor();
  const session = useAutomationHandoffStore((s) => s.session);
  const refinePanelOpen = useAutomationHandoffStore((s) => s.refinePanelOpen);
  const setRefinePanelOpen = useAutomationHandoffStore((s) => s.setRefinePanelOpen);
  const toggleReviewPoint = useAutomationHandoffStore((s) => s.toggleReviewPoint);
  const clearSession = useAutomationHandoffStore((s) => s.clearSession);
  const project = useProjectStore((s) => s.project);
  const [submitting, setSubmitting] = useState(false);

  if (!session || session.projectId !== project.id) return null;

  const unresolvedCount = session.reviewPoints.filter((p) => !p.resolved).length;
  const subtitleCount = project.timeline.subtitles.length;

  const handleSeek = (time: number) => {
    void getPlaybackBridge().seek(Math.max(0, time));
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

  const handleDownload = () => {
    const result = downloadAutomationDraftJson(
      useProjectStore.getState().getFullProject(),
      session,
    );
    toast.success(translateNow("Draft downloaded"), result.filename);
  };

  return (
    <>
      <div
        role="region"
        aria-label={t("Automation draft")}
        data-testid="automation-handoff-banner"
        className="flex flex-wrap items-center gap-2 border-b border-border bg-bg-1 px-3 py-1.5 text-xs text-fg"
      >
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="inline-flex items-center rounded bg-accent/15 px-1.5 py-0.5 font-semibold text-accent">
            {session.taskId || t("Automation draft")}
          </span>
          {session.deliveredAt ? (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-400">
              <Check size={12} aria-hidden />
              {t("Delivered")}
            </span>
          ) : null}
        </div>

        {!phone && session.reviewPoints.length > 0 ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="text-fg-3 shrink-0">{t("Review points")}:</span>
            {session.reviewPoints.map((point) => (
              <div
                key={point.id}
                className={`inline-flex items-center rounded-md border text-[11px] ${
                  point.resolved
                    ? "border-border bg-bg-2/60 text-fg-3 line-through"
                    : point.severity === "warning"
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                      : "border-border bg-bg-2 text-fg"
                }`}
              >
                <button
                  type="button"
                  title={point.reason || point.label}
                  onClick={() => handleSeek(point.time)}
                  className="px-2 py-0.5 hover:text-accent transition-colors"
                >
                  {formatReviewTime(point.time)} {point.label}
                </button>
                <button
                  type="button"
                  aria-label={point.label}
                  aria-pressed={Boolean(point.resolved)}
                  onClick={() => toggleReviewPoint(point.id)}
                  className="border-l border-border/60 px-1.5 py-0.5 hover:bg-bg-3 transition-colors"
                >
                  <Check size={11} aria-hidden />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="min-w-0 flex-1" />
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            size="sm"
            variant={refinePanelOpen ? "default" : "secondary"}
            onClick={() => setRefinePanelOpen(!refinePanelOpen)}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <ListChecks size={12} aria-hidden />
            {t("Quick refine")}
            {unresolvedCount + subtitleCount > 0 ? (
              <span className="rounded bg-bg/50 px-1 text-[10px]">
                {unresolvedCount > 0 ? unresolvedCount : subtitleCount}
              </span>
            ) : null}
          </Button>
          {session.callbackUrl ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={submitting}
                onClick={() => void handleDeliver()}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Send size={12} aria-hidden />
                {submitting ? t("Submitting…") : t("Submit edited draft")}
              </Button>
              {!phone ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleDownload}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <Download size={12} aria-hidden />
                  {t("Download draft JSON")}
                </Button>
              ) : null}
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={handleDownload}
              className="h-7 gap-1 px-2.5 text-xs"
            >
              <Download size={12} aria-hidden />
              {t("Download draft JSON")}
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={t("Dismiss handoff bar")}
            onClick={clearSession}
            className="h-7 w-7"
          >
            <X size={13} aria-hidden />
          </Button>
        </div>
      </div>
      <AutomationRefinePanel />
    </>
  );
}
