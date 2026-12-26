import { useEffect, useState } from "react";
import { useT } from "@openreel/i18n/react";
import { useKieAIStore } from "../stores/kieai-store";
import { useProjectStore } from "../stores/project-store";

type Poller = typeof import("../hooks/KieAIPollerHost").default;

/** Keep the optional client off the welcome screen and out of unrelated projects. */
export function BackgroundGenerations() {
  const projectId = useProjectStore((s) =>
    s.hasOpenProject ? s.project.id : null,
  );
  const hasWork = useKieAIStore((s) =>
    projectId !== null && s.tasks.some((task) => task.projectId === projectId),
  );
  // Include failed and detached receipts. The poller also repairs placeholders
  // on reopen and handles a previously removed placeholder coming back on undo.
  return hasWork ? <ProjectPoller key={projectId} /> : null;
}

function ProjectPoller() {
  const [Host, setHost] = useState<Poller | "failed" | null>(null);

  useEffect(() => {
    if (Host === "failed") {
      const retry = () => setHost(null);
      window.addEventListener("online", retry);
      return () => window.removeEventListener("online", retry);
    }
    if (Host) return;

    // A rejected lazy import must not tear down the editor or mark a queued
    // generation failed. A retry only reloads the module, never resubmits a job.
    let active = true;
    void import("../hooks/KieAIPollerHost").then(
      (module) => {
        if (active) setHost(() => module.default);
      },
      () => {
        if (active) setHost("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [Host]);

  if (Host === "failed") return <LoadFailure retry={() => setHost(null)} />;
  return Host ? <Host /> : null;
}

function LoadFailure({ retry }: { retry: () => void }) {
  const t = useT();
  const [dismissed, setDismissed] = useState(false);
  // Hiding the notice keeps reconnect handling active.
  if (dismissed) return null;
  return (
    <div
      role="status"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg border border-border bg-bg-1 px-4 py-2 text-sm text-fg shadow-lg"
    >
      <span>{t("{name} could not load.", { name: "KieAI" })}</span>
      <button type="button" className="pointer-events-auto font-medium underline" onClick={retry}>
        {t("Retry")}
      </button>
      <button type="button" className="pointer-events-auto text-fg-muted" onClick={() => setDismissed(true)}>
        {t("Dismiss")}
      </button>
    </div>
  );
}
