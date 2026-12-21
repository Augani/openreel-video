import { useCollabStore } from "../services/collab/collab-store";
import type { JSX } from "react";
import { Suspense, lazy, useEffect, useState } from "react";
import { WindowControls } from "./shell/WindowControls";
import App from "../App";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { useProjectStore } from "../stores/project-store";
import { useEngineStore } from "../stores/engine-store";
import { openEditorProject } from "../services/project-replacement";
import { autoSaveManager } from "../services/auto-save";
import { UpdateBanner } from "./UpdateBanner";
import {
  installRendererCrashHandlers,
  reportRendererCrash,
} from "./crash-reporting";
import { useSettingsStore } from "../stores/settings-store";
import { usePluginManagerStore } from "../stores/plugin-manager-store";
import { useProjectManagerStore } from "../stores/project-manager-store";
import { keyboardShortcuts } from "../services/keyboard-shortcuts";
import { loadEditorModule } from "../editor-loader";
import { useOnboardingStore } from "../stores/onboarding-store";
import { installOnboardingSync } from "../components/onboarding/shell/onboarding-sync";
import { handleProjectOpenedOnWelcomeRoute, isWelcomeRoute } from "../components/onboarding/shell/agent-flip";
import { withUserProjectCreation } from "../components/onboarding/shell/project-intent";

// Sheets (and their chunks) only load once something asks for one; the host is just a router.
const OnboardingHost = lazy(() => import("../components/onboarding/shell/OnboardingHost"));

function mark(name: string): void {
  try {
    performance.mark(name);
  } catch {
    // Marks are diagnostics only.
  }
}

export function DesktopApp(): JSX.Element {
  const [editorRoute, setEditorRoute] = useState(() =>
    window.location.hash.startsWith("#/editor"),
  );
  useEffect(() => {
    mark("openreel:desktop-app-mounted");
    // Recovery should reach the welcome screen without rerunning a failing
    // speculative import or touching media devices. The editor still initializes
    // normally when the user opens a project.
    if (new URLSearchParams(window.location.search).get("recovery") === "1") return;
    // Warm the editor chunk and the engines (WebGPU adapter/device, audio,
    // playback, export: ~1.1 s measured in the real app) while the welcome
    // screen is showing, so "New project" does not wait for them. initialize()
    // is idempotent and the editor hook awaits an in-flight init.
    const warm = () => {
      mark("openreel:warm-start");
      void loadEditorModule()
        .then(async () => {
          mark("openreel:warm-editor");
          // On Windows, don't initialize graphics and audio drivers or compile
          // shaders speculatively while the user is on the welcome screen.
          if (/Win/i.test(navigator.platform)) return;
          await useEngineStore.getState().initialize();
          // Compile effect shaders in advance on supported welcome screens.
          const bridge = await import("../bridges/effects-bridge");
          await bridge.initializeEffectsBridge();
        })
        .catch((error) => {
          console.warn("[desktop] editor warm-up failed", error);
        })
        .finally(() => {
          mark("openreel:warm-done");
        });
    };
    const useIdle = typeof window.requestIdleCallback === "function";
    const idle = useIdle
      ? window.requestIdleCallback(warm, { timeout: 300 })
      : window.setTimeout(warm, 1500);
    return () => {
      if (useIdle) window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, []);
  useEffect(() => {
    mark(editorRoute ? "openreel:editor-mounted" : "openreel:welcome-visible");
  }, [editorRoute]);
  // Returning users need no onboarding code until they open a sheet.
  const sheetRequested = useOnboardingStore((state) => Boolean(state.openSheet));
  useEffect(() => installOnboardingSync(), []);
  useEffect(() => {
    const update = () =>
      setEditorRoute(window.location.hash.startsWith("#/editor"));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  // Drive native-menu actions into the app: undo/redo hit the project store
  // directly; new/open use the same project flow as the shared editor.
  useEffect(() => {
    const bridge = window.openreel;
    if (!bridge?.onMenuAction) return;
    return bridge.onMenuAction((id) => {
      switch (id) {
        case "undo":
          void useProjectStore.getState().undo();
          break;
        case "redo":
          void useProjectStore.getState().redo();
          break;
        case "selectAll": {
          const active = document.activeElement;
          const editable = active instanceof HTMLElement
            ? active.closest('[contenteditable]:not([contenteditable="false"])')
            : null;
          if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
            active.select();
          } else if (editable) {
            window.getSelection()?.selectAllChildren(editable);
          } else {
            keyboardShortcuts.runCommand("selection.selectAll");
          }
          break;
        }
        case "newProject":
          // Onboarding is retired by the #/new flow once the project exists, so a cancel keeps it.
          window.location.hash = "#/new";
          break;
        case "showWelcomeSetup": {
          useOnboardingStore.getState().reopenBand();
          const route = window.location.hash.split("?")[0];
          if (route !== "#/welcome") window.location.hash = "#/welcome";
          break;
        }
        case "openLessons":
          useOnboardingStore.getState().showSheet("lessons");
          break;
        case "connectAgent":
          useOnboardingStore.getState().showSheet("agent");
          break;
        case "open":
          void withUserProjectCreation(() => openEditorProject())
            .then((opened) => {
              if (!opened) return;
              useOnboardingStore.getState().skip("user");
              window.location.hash = "#/editor";
            })
            .catch((error: unknown) => {
              reportRendererCrash({
                type: "project-open-error",
                message: error instanceof Error ? error.message : String(error),
              });
              useProjectStore.setState({
                error: "Could not open the project. Please try again.",
              });
            });
          break;
        case "export":
          window.dispatchEvent(new CustomEvent(`openreel:menu:${id}`));
          break;
        case "settings":
          useSettingsStore.getState().openSettings();
          break;
        case "collaborate":
          useCollabStore.getState().openDialog();
          break;
        case "projectManager":
          useProjectManagerStore.getState().setOpen(true);
          break;
        case "managePlugins":
          usePluginManagerStore.getState().setOpen(true);
          break;
      }
    });
  }, []);

  // Files the OS opened with the app (double-click, Open With, a second launch with a file): a project opens, caption
  // files are imported into the open project (or into the one the user picks). Loaded only when a file arrives.
  useEffect(() => {
    const api = window.openreel?.openFiles;
    if (!api) return;
    const deliver = (items: Array<{ kind: "project" | "captions"; path: string }>) => {
      if (!items.length) return;
      void import("../services/open-files")
        .then((m) => m.handleOpenedFiles(items))
        .catch((error: unknown) => reportRendererCrash({ type: "open-file-error", message: error instanceof Error ? error.message : String(error) }));
    };
    const off = api.onOpen(deliver);
    void api.take().then(deliver).catch(() => undefined);
    return off;
  }, []);

  // MCP clients can create or open a project while the start screen is shown.
  useEffect(
    () =>
      useProjectStore.subscribe((state, previous) => {
        if (
          !state.hasOpenProject ||
          (previous.hasOpenProject && state.project.id === previous.project.id)
        )
          return;
        if (isWelcomeRoute(window.location.hash)) {
          // An MCP client created or opened a project while the welcome UI (band or a sheet) was up:
          // retire onboarding quietly (skippedBy "agent") and flip to the editor.
          handleProjectOpenedOnWelcomeRoute();
          window.location.hash = "#/editor";
        }
      }),
    [],
  );

  // Forward uncaught renderer errors + unhandled rejections to the native crash
  // collector so editor-side faults are captured alongside main-process crashes.
  useEffect(() => installRendererCrashHandlers(), []);

  // Serve main-process MCP tool calls against the live editor so external MCP
  // clients drive the open project through the same tool layer as the chat panel.
  // Also back the export_* job tools with a runner that renders via the export
  // engine to a local file (the app's export folder, or the agent's outputPath inside the allowed
  // roots) and returns its path, size and SHA-256. Nothing is uploaded.
  // Connect IPC immediately, but only load the registry and export runner when
  // the first request arrives. An idle callback can still interrupt a drag or
  // playback once module evaluation starts.
  useEffect(() => {
    type Listener = typeof import("../services/agent/mcp-listener");
    let loading: Promise<Listener> | undefined;
    // Concurrent requests share one initialization. A failed import can retry.
    const loadAgentStack = (): Promise<Listener> => {
      loading ??= Promise.all([
        import("../services/agent/host-singleton"),
        import("../services/agent/export-job-runner"),
        import("../services/agent/mcp-listener"),
      ]).then(([host, jobs, listener]) => {
        host.getLiveEditorHost().setJobRunner(jobs.createExportJobRunner());
        return listener;
      }).catch((error) => {
        loading = undefined;
        throw error;
      });
      return loading;
    };
    return window.openreel?.mcp?.onRequest(async (req) => {
      const listener = await loadAgentStack();
      return listener.handleMcpBridgeRequest(req);
    });
  }, []);

  // Answer the native unsaved-changes guard on window close / quit: report
  // dirty state and flush pending changes on request.
  useEffect(() => {
    const lifecycle = window.openreel?.lifecycle;
    if (!lifecycle) return;
    const offQuery = lifecycle.onQueryUnsaved(() =>
      autoSaveManager.hasUnsavedChanges(
        useProjectStore.getState().getFullProject(),
      ),
    );
    const offFlush = lifecycle.onFlush(() =>
      useProjectStore.getState().forceSave(),
    );
    return () => {
      offQuery();
      offFlush();
    };
  }, []);

  return (
    <div
      className="isolate flex h-screen w-screen flex-col overflow-hidden bg-bg text-fg"
      data-testid="desktop-app"
    >
      {!editorRoute && (
        <div
          className="flex h-11 shrink-0 items-center justify-end border-b border-border bg-bg-1"
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
        >
          <WindowControls
            platform={
              /Mac/i.test(navigator.platform)
                ? "darwin"
                : /Win/i.test(navigator.platform)
                  ? "win32"
                  : "linux"
            }
          />
        </div>
      )}
      <div className="min-h-0 flex-1">
        <ErrorBoundary
          onError={(error, info) =>
            reportRendererCrash({
              type: "react-error",
              message: error.message,
              stack: error.stack,
              context: { componentStack: info.componentStack },
            })
          }
        >
          <App />
        </ErrorBoundary>
      </div>
      <UpdateBanner />
      {sheetRequested && (
        <Suspense fallback={null}>
          <OnboardingHost />
        </Suspense>
      )}
    </div>
  );
}
