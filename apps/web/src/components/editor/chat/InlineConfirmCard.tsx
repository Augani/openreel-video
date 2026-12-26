import type { JSX } from "react";
import { Button } from "@openreel/ui";
import { AlertTriangle } from "@/icons/lucide-compat";
import type { StepReview, ToolCall } from "@openreel/agent";
import { useChatStore } from "../../../stores/chat-store";
import { useT } from "@openreel/i18n/react";

export function InlineConfirmCard({ call }: { call: ToolCall }): JSX.Element {
  const t = useT();
  const resolveConfirm = useChatStore((s) => s.resolveConfirm);
  const argKeys = Object.keys(call.args ?? {});

  return (
    <div className="workspace-chat-confirm rounded-lg border border-status-warning/40 bg-status-warning/10 p-2.5 text-[12px]">
      <div className="mb-1 flex items-center gap-1.5 font-medium text-fg">
        <AlertTriangle size={13} className="text-status-warning" />
        {t("Confirm action")}
      </div>
      <p className="mb-2 text-[12px] leading-5 text-fg-2">
        {t("The assistant wants to run")}{" "}
        <span className="font-mono text-fg">{call.name}</span>{t(", which may modify your project or incur cost.")}
      </p>
      {argKeys.length > 0 && (
        <pre className="mb-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-bg-2 p-1.5 font-mono text-[10px] text-fg-2">
          {JSON.stringify(call.args, null, 2)}
        </pre>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          onClick={() => resolveConfirm("approve")}
          className="h-7 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg hover:bg-accent/90"
        >{t("Approve")}</Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => resolveConfirm("approve_for_turn")}
          className="h-7 rounded-md border border-border bg-bg-2 px-2.5 py-1 text-[11px] font-medium text-fg-2 hover:bg-hover"
        >{t("Approve all this turn")}</Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => resolveConfirm("reject")}
          className="h-7 rounded-md px-2.5 py-1 text-[11px] font-medium text-status-error hover:bg-status-error/10 hover:text-status-error"
        >{t("Reject")}</Button>
      </div>
    </div>
  );
}

export function StepReviewCard({ review }: { review: StepReview }): JSX.Element {
  const t = useT();
  const resolveConfirm = useChatStore(s => s.resolveConfirm);
  const stop = useChatStore(s => s.stop);
  // Reuse only a contact sheet already shown to the model in this turn.
  // A review must never render a new frame or reveal a previous project's media.
  const sheet = useChatStore(s => {
    const calls = s.messages.at(-1)?.toolCalls ?? [];
    for (let i = calls.length - 1; i >= 0; --i) {
      const call = calls[i];
      if (call.name !== "inspect_frames" && call.name !== "inspect_preview") continue;
      const image = call.result?.image;
      if (!call.args.mediaId && image?.mimeType === "image/jpeg" && image.dataUrl.startsWith("data:image/jpeg;base64,")) {
        return image.dataUrl;
      }
    }
  });
  return (
    <section aria-label={t("Draft paused")} className="workspace-chat-confirm rounded-lg border border-border bg-bg-2 p-3 text-[12px]">
      <div role="status" className="space-y-1 leading-5 text-fg-2">
        <h3 className="font-medium text-fg">{t("Draft paused")}</h3>
        <p>{t("The assistant has used {count} model steps. Continue for up to {more} more? Your provider may charge for these steps.", {
          count: review.completed, more: review.additional,
        })}</p>
        {review.finalBatch && <p className="text-status-warning">{t("This is the last batch. If the edit is still unfinished, the draft will be discarded.")}</p>}
      </div>
      {sheet && <figure className="mt-2">
        <figcaption className="mb-1 text-[11px] text-fg-muted">{t("Last timeline inspection")}</figcaption>
        <img className="h-24 w-full rounded bg-black object-contain" src={sheet} alt={t("Last timeline inspection")} />
      </figure>}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" className="h-8 px-3 text-xs" onClick={() => resolveConfirm("continue")}>
          {t("Continue editing")}
        </Button>
        <Button type="button" size="sm" variant="secondary" className="h-8 px-3 text-xs" onClick={stop}>
          {t("Discard draft")}
        </Button>
      </div>
    </section>
  );
}
