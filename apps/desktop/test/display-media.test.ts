import { describe, expect, it, vi } from "vitest";

const { setDisplayMediaRequestHandler, getSources } = vi.hoisted(() => ({
  setDisplayMediaRequestHandler: vi.fn(),
  getSources: vi.fn(),
}));

vi.mock("electron", () => ({
  shell: { openExternal: vi.fn() },
  systemPreferences: { getMediaAccessStatus: vi.fn(), askForMediaAccess: vi.fn() },
  desktopCapturer: { getSources: (...args: unknown[]) => getSources(...args) },
  screen: { getPrimaryDisplay: () => ({ id: 2 }) },
  session: { defaultSession: { setDisplayMediaRequestHandler } },
  webContents: { fromFrame: () => undefined },
  BrowserWindow: { fromWebContents: () => null, getFocusedWindow: () => null },
}));

import { chooseDisplayMedia, installDisplayMediaHandler, orderSources } from "../src/main/ipc/display-media";

const thumb = { isEmpty: () => false, toJPEG: () => Buffer.from("jpg") };
const screen1 = { id: "screen:1:0", name: "Screen 1", display_id: "1", thumbnail: thumb };
const screen2 = { id: "screen:2:0", name: "Screen 2", display_id: "2", thumbnail: thumb };
const editor = { id: "window:42:0", name: "Editor", display_id: "", thumbnail: thumb };
const sources = [editor, screen1, screen2];

describe("orderSources", () => {
  it("lists screens first with the primary one leading, then windows", () => {
    expect(orderSources(sources, "2").map((s) => s.id)).toEqual(["screen:2:0", "screen:1:0", "window:42:0"]);
  });

  it("keeps screen order when the primary display is not listed", () => {
    expect(orderSources(sources, "9").map((s) => s.id)).toEqual(["screen:1:0", "screen:2:0", "window:42:0"]);
  });
});

describe("chooseDisplayMedia", () => {
  it("shares the chosen screen or window", () => {
    expect(chooseDisplayMedia(sources, "window:42:0", { audioRequested: false, platform: "win32" })).toEqual({
      video: editor,
    });
  });

  it("adds system audio through loopback on Windows only", () => {
    expect(chooseDisplayMedia(sources, "screen:1:0", { audioRequested: true, platform: "win32" })?.audio).toBe("loopback");
    expect(chooseDisplayMedia(sources, "screen:1:0", { audioRequested: true, platform: "darwin" })?.audio).toBeUndefined();
    expect(chooseDisplayMedia(sources, "screen:1:0", { audioRequested: true, platform: "linux" })?.audio).toBeUndefined();
  });

  it("returns null when the user cancelled or the source is gone", () => {
    expect(chooseDisplayMedia(sources, null, { audioRequested: false, platform: "win32" })).toBeNull();
    expect(chooseDisplayMedia(sources, "window:7:0", { audioRequested: false, platform: "win32" })).toBeNull();
  });
});

describe("installDisplayMediaHandler", () => {
  type Handler = (request: Record<string, unknown>, callback: (choice: unknown) => void) => void;

  function install(pick: ReturnType<typeof vi.fn>): Handler {
    setDisplayMediaRequestHandler.mockClear();
    installDisplayMediaHandler(undefined, "win32", pick as never);
    const [handler, opts] = setDisplayMediaRequestHandler.mock.calls[0];
    expect(opts).toEqual({ useSystemPicker: true });
    return handler as Handler;
  }

  const ask = (handler: Handler, request: Record<string, unknown>) =>
    new Promise((resolve) => handler({ audioRequested: false, videoRequested: true, ...request }, resolve));

  it("shows the picker in screen-first order and shares what the user picks, with system audio", async () => {
    getSources.mockResolvedValueOnce(sources);
    const pick = vi.fn().mockResolvedValue("window:42:0");
    const choice = await ask(install(pick), { securityOrigin: "app://openreel", audioRequested: true });
    expect(choice).toEqual({ video: editor, audio: "loopback" });
    const [listed, labels] = pick.mock.calls[0];
    expect(listed.map((s: { id: string; kind: string }) => `${s.kind}:${s.id}`)).toEqual([
      "screen:screen:2:0",
      "screen:screen:1:0",
      "window:window:42:0",
    ]);
    expect(listed[0].thumbnail).toMatch(/^data:image\/jpeg;base64,/);
    expect(labels).toMatchObject({ title: "Choose what to share", share: "Share", cancel: "Cancel" });
  });

  it("refuses when the user cancels the picker", async () => {
    getSources.mockResolvedValueOnce(sources);
    const choice = await ask(install(vi.fn().mockResolvedValue(null)), { securityOrigin: "app://openreel" });
    expect(choice).toEqual({});
  });

  it("refuses a foreign origin without listing sources or showing the picker", async () => {
    getSources.mockClear();
    const pick = vi.fn();
    const choice = await ask(install(pick), { securityOrigin: "https://example.com" });
    expect(choice).toEqual({});
    expect(getSources).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
  });

  it("refuses when listing sources fails", async () => {
    getSources.mockRejectedValueOnce(new Error("no capture"));
    const choice = await ask(install(vi.fn()), { securityOrigin: "app://openreel" });
    expect(choice).toEqual({});
  });
});
