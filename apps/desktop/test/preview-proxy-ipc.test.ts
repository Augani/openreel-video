import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  generateProxy: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: mocks.handle } }));
vi.mock("../src/main/ipc/media", () => ({ generateProxy: mocks.generateProxy }));

import { CHANNELS } from "../src/shared/ipc-contract";
import { registerPreviewProxyIpc } from "../src/main/ipc/preview-proxy";

const renderer = () => ({ sender: new EventEmitter(), senderFrame: { send: vi.fn() } });
const invoke = (channel: string, event: ReturnType<typeof renderer>, data: unknown) =>
  mocks.handle.mock.calls.find(([name]) => name === channel)![1](event, data);
const jobId = "f3d74b30-a27c-4143-9518-bbea98c9b83b";
const start = (event: ReturnType<typeof renderer>) =>
  invoke(CHANNELS.mediaGenerateProxy, event, { srcPath: "camera.mov", preset: "medium", jobId, anchorDuration: 60 });
const cancel = (event: ReturnType<typeof renderer>) =>
  invoke(CHANNELS.mediaCancelProxy, event, { jobId });

beforeEach(() => {
  mocks.handle.mockClear();
  mocks.generateProxy.mockReset().mockImplementation((_args, _preview, signal: AbortSignal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  );
  registerPreviewProxyIpc();
});

describe("desktop preview cancellation", () => {
  it("sends optional fragments only to the requesting frame during that job", async () => {
    const a = renderer();
    const b = renderer();
    const task = invoke(CHANNELS.mediaGenerateProxy, a, {
      srcPath: "video.mp4", preset: "medium", jobId, anchorDuration: 30, fragments: true,
    });
    const other = start(b);
    const preview = mocks.generateProxy.mock.calls[0][1];
    expect(mocks.generateProxy.mock.calls[1][1].onFragment).toBeUndefined();
    const fragment = new ArrayBuffer(42);
    preview.onFragment(fragment);
    expect(a.senderFrame.send).toHaveBeenCalledWith(CHANNELS.mediaProxyAnchor, { id: jobId, fragment });
    expect(b.senderFrame.send).not.toHaveBeenCalled();
    await expect(cancel(a)).resolves.toBe(true);
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    preview.onFragment(fragment);
    expect(a.senderFrame.send).toHaveBeenCalledOnce();
    await cancel(b);
    await expect(other).rejects.toMatchObject({ name: "AbortError" });
  });

  it("uses the originating frame for cancellation and for preview JPEGs", async () => {
    const a = renderer();
    const b = renderer();
    const first = start(a);
    await expect(cancel(b)).resolves.toBe(false);
    await expect(start(a)).rejects.toThrow("already running");
    const second = start(b);
    const preview = mocks.generateProxy.mock.calls[0][1];
    const jpeg = new ArrayBuffer(2);
    preview.onFrame(30, jpeg);
    expect(a.senderFrame.send).toHaveBeenCalledWith(CHANNELS.mediaProxyAnchor, { id: jobId, time: 30, jpeg });
    expect(b.senderFrame.send).not.toHaveBeenCalled();
    await expect(cancel(a)).resolves.toBe(true);
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    preview.onFrame(31, jpeg);
    expect(a.senderFrame.send).toHaveBeenCalledOnce();
    expect(mocks.generateProxy.mock.calls[1][2].aborted).toBe(false);
    await expect(cancel(a)).resolves.toBe(false);
    await expect(cancel(b)).resolves.toBe(true);
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(a.sender.eventNames()).toEqual([]);
    expect(b.sender.eventNames()).toEqual([]);
  });

  it.each(["destroyed", "did-navigate", "render-process-gone"])("cancels on %s and releases listeners", async (reason) => {
    const event = renderer();
    const job = start(event);
    event.sender.emit(reason);
    await expect(job).rejects.toMatchObject({ name: "AbortError" });
    expect(event.sender.eventNames()).toEqual([]);
    await expect(cancel(event)).resolves.toBe(false);
  });

  it("releases a completed job and accepts later work in the same editor", async () => {
    const event = renderer();
    mocks.generateProxy.mockResolvedValue({ outPath: "preview.mp4" });
    await start(event);
    await expect(cancel(event)).resolves.toBe(false);
    await start(event);
    expect(event.sender.eventNames()).toEqual([]);
    expect(mocks.generateProxy).toHaveBeenCalledTimes(2);
    await expect(invoke(CHANNELS.mediaCancelProxy, event, { jobId: "bad" })).rejects.toThrow("invalid payload");
  });
});
