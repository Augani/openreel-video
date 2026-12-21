import { dialog, type BrowserWindow } from "electron";
import { nativeT } from "./language-state";
import { isQuitting } from "./lifecycle";

/**
 * If the renderer goes away, even React's error boundary and the custom title
 * bar are gone. Keep the same BrowserWindow, IPC registrations and profile.
 * Only navigate automatically when the document is already dead or never
 * loaded. A slow import or export is not a reason to discard a live document.
 */
export function loadEditorWithRecovery(win: BrowserWindow, entry: string): void {
  const contents = win.webContents;
  let attempt = 0;
  let retryUsed = false;
  let prompting = false;
  const alive = () => !win.isDestroyed() && !contents.isDestroyed() && !isQuitting();

  function load(recovery: boolean): void {
    const id = ++attempt;
    void win.loadURL(recovery ? entry + "?recovery=1" : entry).catch((error: unknown) => {
      // An interrupted navigation may already have a newer document in flight.
      if (id !== attempt || (error as { code?: string })?.code === "ERR_ABORTED") return;
      failed("load");
    });
  }

  function failed(reason: string): void {
    if (!alive() || prompting) return;
    ++attempt;
    console.warn("[editor] renderer unavailable:", reason);
    if (!retryUsed) {
      retryUsed = true;
      load(true);
      return;
    }

    // Repeated failures need a native prompt. A modal on an invisible MCP
    // window would block automation, so wait until the user opens it.
    prompting = true;
    const prompt = async (): Promise<void> => {
      if (!alive()) return;
      const { response } = await dialog.showMessageBox(win, {
        type: "error",
        title: "OpenReel Video",
        message: nativeT("The editor stopped unexpectedly."),
        detail: nativeT("Reopen the editor to try again. Changes since the last save may be lost."),
        buttons: [nativeT("Reopen"), nativeT("Close")],
        defaultId: 0,
        cancelId: 1,
      });
      prompting = false;
      if (!alive()) return;
      if (response === 0) load(true);
      else win.destroy(); // The failed renderer cannot answer the unsaved-changes query.
    };
    if (win.isVisible()) void prompt();
    else win.once("show", () => void prompt());
  }

  contents.on("render-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") failed(details.reason);
  });
  load(false);
}
