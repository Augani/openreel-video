import { useEffect, useRef, useState } from "react";
import { translateNow } from "@openreel/i18n/translate";
import { useRouter } from "./use-router";
import { toast } from "../stores/notification-store";
import { loadAutomationManifestFromUrl } from "../services/automation-draft-manifest";

const HANDOFF_SEARCH_KEYS = ["manifest", "callback", "taskId", "token"] as const;

function stripHandoffSearchParams(): void {
  if (typeof window === "undefined" || !window.location.search) return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of HANDOFF_SEARCH_KEYS) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) {
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
}

export function useAutomationHandoff(): {
  isLoadingManifest: boolean;
  manifestMessage: string;
} {
  const { params, navigate } = useRouter();
  const [isLoadingManifest, setIsLoadingManifest] = useState(false);
  const [manifestMessage, setManifestMessage] = useState("Loading automation draft...");
  const handledKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const manifestUrl = params.manifest?.trim();
    if (!manifestUrl) return;

    const requestKey = JSON.stringify({
      manifest: manifestUrl,
      callback: params.callback ?? "",
      taskId: params.taskId ?? "",
      token: params.token ?? "",
    });
    if (handledKeyRef.current === requestKey) return;
    handledKeyRef.current = requestKey;

    setIsLoadingManifest(true);
    setManifestMessage(translateNow("Loading automation draft…"));

    void (async () => {
      try {
        const result = await loadAutomationManifestFromUrl(
          manifestUrl,
          {
            callbackUrl: params.callback?.trim() || undefined,
            taskId: params.taskId?.trim() || undefined,
            callbackToken: params.token?.trim() || undefined,
          },
          (progressMessage) => {
            if (mountedRef.current) {
              setManifestMessage(progressMessage);
            }
          },
        );
        if (!mountedRef.current) return;

        stripHandoffSearchParams();
        navigate("editor");

        const summary = translateNow(
          "Imported {tracks} tracks, {clips} clips and {captions} captions.",
          {
            tracks: String(result.report.trackCount),
            clips: String(result.report.clipCount),
            captions: String(result.report.subtitleCount),
          },
        );
        if (result.report.missingMedia.length > 0) {
          toast.warning(
            translateNow("Automation draft"),
            `${summary} ${translateNow("Missing: {names}", {
              names: result.report.missingMedia.slice(0, 4).join("、"),
            })}`,
          );
        } else {
          toast.success(translateNow("Automation draft"), summary);
        }
        if (result.report.largeMediaWarning) {
          toast.warning(
            translateNow("Automation draft"),
            translateNow(
              "Draft media is large for mobile. Consider using proxy preview or editing on desktop.",
            ),
          );
        }
      } catch (error) {
        if (!mountedRef.current) return;
        toast.error(
          translateNow("Could not load automation draft"),
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        if (mountedRef.current) {
          setIsLoadingManifest(false);
        }
      }
    })();
  }, [params.manifest, params.callback, params.taskId, params.token, navigate]);

  return { isLoadingManifest, manifestMessage };
}
