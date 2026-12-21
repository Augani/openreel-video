import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadEditorWithRecovery } from "../src/main/editor-recovery";

const mocks = vi.hoisted(() => ({ prompt: vi.fn(), quitting: false }));
vi.mock("electron", () => ({ dialog: { showMessageBox: mocks.prompt } }));
vi.mock("../src/main/lifecycle", () => ({ isQuitting: () => mocks.quitting }));
vi.mock("../src/main/language-state", () => ({ nativeT: (message: string) => message }));

const entry = "app://openreel/index.html";
function fixture() {
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: vi.fn(() => false) });
  const win = Object.assign(new EventEmitter(), {
    webContents, isVisible: vi.fn(() => true), isDestroyed: vi.fn(() => false),
    loadURL: vi.fn(async (_url: string) => {}), destroy: vi.fn(),
  });
  const start = () => loadEditorWithRecovery(win as unknown as BrowserWindow, entry);
  const exit = (reason = "crashed") => webContents.emit("render-process-gone", {}, { reason });
  return { win, start, exit };
}

describe("desktop editor recovery", () => {
  beforeEach(() => {
    mocks.quitting = false;
    mocks.prompt.mockReset().mockResolvedValue({ response: 0 });
  });

  it("recovers a dead renderer once, then requires a user choice", async () => {
    const { win, start, exit } = fixture();
    start();
    win.webContents.emit("unresponsive");
    expect(win.loadURL).toHaveBeenCalledTimes(1);
    exit("oom");
    expect(win.loadURL).toHaveBeenLastCalledWith(entry + "?recovery=1");
    expect(mocks.prompt).not.toHaveBeenCalled();
    exit();
    exit();
    expect(mocks.prompt).toHaveBeenCalledTimes(1);
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(win.loadURL).toHaveBeenCalledTimes(3));
  });

  it("recovers a failed first navigation, ignoring stale rejections", async () => {
    const { win, start, exit } = fixture();
    win.loadURL.mockRejectedValueOnce(new Error("load failed"));
    start();
    exit();
    await Promise.resolve();
    expect(win.loadURL).toHaveBeenCalledTimes(2);
    expect(mocks.prompt).not.toHaveBeenCalled();
  });

  it("does not loop when the renderer files cannot be loaded", async () => {
    const { win, start } = fixture();
    win.loadURL.mockRejectedValue(new Error("missing file"));
    mocks.prompt.mockResolvedValueOnce({ response: 1 });
    start();
    await vi.waitFor(() => expect(win.destroy).toHaveBeenCalledOnce());
    expect(win.loadURL).toHaveBeenCalledTimes(2);
  });

  it("skips aborted navigation, clean shutdown and destroyed windows", async () => {
    const { win, start, exit } = fixture();
    win.loadURL.mockRejectedValueOnce({ code: "ERR_ABORTED" });
    start();
    await Promise.resolve();
    exit("clean-exit");
    mocks.quitting = true;
    exit();
    mocks.quitting = false;
    win.isDestroyed.mockReturnValue(true);
    exit();
    expect(win.loadURL).toHaveBeenCalledTimes(1);
  });

  it("does not pop up a native dialog for a hidden automation window", () => {
    const { win, start, exit } = fixture();
    win.isVisible.mockReturnValue(false);
    start();
    exit();
    exit();
    expect(mocks.prompt).not.toHaveBeenCalled();
    win.emit("show");
    expect(mocks.prompt).toHaveBeenCalledOnce();
  });
});
