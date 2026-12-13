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
}));

import { chooseDisplayMedia, installDisplayMediaHandler } from "../src/main/ipc/display-media";

const screens = [
  { id: "screen:1:0", name: "Screen 1", display_id: "1" },
  { id: "screen:2:0", name: "Screen 2", display_id: "2" },
];

describe("chooseDisplayMedia", () => {
  it("shares the primary screen", () => {
    expect(chooseDisplayMedia(screens, { primaryDisplayId: "2", audioRequested: false, platform: "win32" })).toEqual({
      video: screens[1],
    });
  });

  it("falls back to the first screen when the primary one is not listed", () => {
    expect(chooseDisplayMedia(screens, { primaryDisplayId: "9", audioRequested: false, platform: "linux" })?.video).toBe(
      screens[0],
    );
  });

  it("adds system audio through loopback on Windows only", () => {
    expect(chooseDisplayMedia(screens, { audioRequested: true, platform: "win32" })?.audio).toBe("loopback");
    expect(chooseDisplayMedia(screens, { audioRequested: true, platform: "darwin" })?.audio).toBeUndefined();
    expect(chooseDisplayMedia(screens, { audioRequested: true, platform: "linux" })?.audio).toBeUndefined();
  });

  it("returns null when there is no screen", () => {
    expect(chooseDisplayMedia([], { audioRequested: false, platform: "win32" })).toBeNull();
  });
});

describe("installDisplayMediaHandler", () => {
  type Handler = (request: Record<string, unknown>, callback: (choice: unknown) => void) => void;

  function install(): Handler {
    setDisplayMediaRequestHandler.mockClear();
    installDisplayMediaHandler(undefined, "win32");
    const [handler, opts] = setDisplayMediaRequestHandler.mock.calls[0];
    expect(opts).toEqual({ useSystemPicker: true });
    return handler as Handler;
  }

  it("answers the app's own request with the primary screen and system audio", async () => {
    getSources.mockResolvedValueOnce(screens);
    const handler = install();
    const choice = await new Promise((resolve) =>
      handler({ securityOrigin: "app://openreel", audioRequested: true, videoRequested: true }, resolve),
    );
    expect(choice).toEqual({ video: screens[1], audio: "loopback" });
  });

  it("refuses a foreign origin without listing sources", async () => {
    getSources.mockClear();
    const handler = install();
    const choice = await new Promise((resolve) =>
      handler({ securityOrigin: "https://example.com", audioRequested: false, videoRequested: true }, resolve),
    );
    expect(choice).toEqual({});
    expect(getSources).not.toHaveBeenCalled();
  });

  it("refuses when listing sources fails", async () => {
    getSources.mockRejectedValueOnce(new Error("no capture"));
    const handler = install();
    const choice = await new Promise((resolve) =>
      handler({ securityOrigin: "app://openreel", audioRequested: false, videoRequested: true }, resolve),
    );
    expect(choice).toEqual({});
  });
});
