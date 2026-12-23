import { describe, expect, it, vi } from "vitest";
import { IntervalGate, NativeFrameDrops, NativeFrameGate, VideoFrameTokens } from "./native-frame-gate";

describe("native dropped frames", () => {
  it("counts the active video's new drops once and includes the last interval on pause", () => {
    const count = vi.fn();
    const tracker = new NativeFrameDrops(count);
    let total = 8;
    const read = vi.fn(() => ({ droppedVideoFrames: total }));
    const video = { getVideoPlaybackQuality: read } as unknown as HTMLVideoElement;
    tracker.observe(video, 100);
    total += 3;
    tracker.observe(video, 120);
    expect(read).toHaveBeenCalledOnce();
    tracker.observe(video, 350);
    tracker.observe(video, 600);
    expect(count.mock.calls).toEqual([[3]]);
    total += 1;
    tracker.finish();
    tracker.finish();
    expect(count.mock.calls).toEqual([[3], [1]]);
    // A cached element can accumulate more drops outside the next run.
    total = 25;
    tracker.observe(video, 700);
    tracker.finish();
    expect(count.mock.calls).toEqual([[3], [1]]);
  });

  it("takes a fresh baseline on cuts, counter resets and unavailable samples", () => {
    const count = vi.fn();
    const tracker = new NativeFrameDrops(count);
    let a = 3;
    let b = 30;
    const one = { getVideoPlaybackQuality: () => ({ droppedVideoFrames: a }) } as HTMLVideoElement;
    const two = { getVideoPlaybackQuality: () => ({ droppedVideoFrames: b }) } as HTMLVideoElement;
    tracker.observe(one, 0);
    a++;
    tracker.observe(two, 20);
    b = 1;
    tracker.observe(two, 400);
    b += 2;
    tracker.observe(two, 700);
    tracker.observe({} as HTMLVideoElement, 710);
    tracker.observe({ getVideoPlaybackQuality: () => { throw new Error("not available"); } } as unknown as HTMLVideoElement, 720);
    tracker.finish();
    expect(count.mock.calls).toEqual([[1], [2]]);
  });
});

function fakeVideo(withApi = true) {
  const callbacks = new Map<number, () => void>();
  let next = 1;
  const request = vi.fn((cb: () => void) => {
    const id = next++;
    callbacks.set(id, cb);
    return id;
  });
  const video = {
    requestVideoFrameCallback: withApi ? request : undefined,
    cancelVideoFrameCallback: vi.fn((id: number) => void callbacks.delete(id)),
  } as unknown as HTMLVideoElement;
  const present = () => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const cb of pending) cb();
  };
  return { video, present, callbacks, request };
}

describe("NativeFrameGate", () => {
  it("skips an identical key and draws when it changes", () => {
    const gate = new NativeFrameGate();
    expect(gate.shouldDraw("a")).toBe(true);
    expect(gate.shouldDraw("a")).toBe(false);
    expect(gate.shouldDraw("b")).toBe(true);
    expect(gate.shouldDraw("a")).toBe(true);
  });

  it("always draws on a null key and forgets the previous key", () => {
    const gate = new NativeFrameGate();
    gate.shouldDraw("a");
    expect(gate.shouldDraw(null)).toBe(true);
    expect(gate.shouldDraw("a")).toBe(true);
  });

  it("reset forces the next draw", () => {
    const gate = new NativeFrameGate();
    gate.shouldDraw("a");
    gate.reset();
    expect(gate.shouldDraw("a")).toBe(true);
  });
});

describe("VideoFrameTokens", () => {
  it("counts presented frames and re-arms the callback", () => {
    const tokens = new VideoFrameTokens();
    const { video, present } = fakeVideo();
    expect(tokens.token(video)).toBeNull();
    tokens.watch(video);
    expect(tokens.token(video)).toBe(0);
    present();
    present();
    expect(tokens.token(video)).toBe(2);
  });

  it("watches an element once", () => {
    const tokens = new VideoFrameTokens();
    const { video, request } = fakeVideo();
    tokens.watch(video);
    tokens.watch(video);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("returns null without requestVideoFrameCallback so the caller always redraws", () => {
    const tokens = new VideoFrameTokens();
    const { video } = fakeVideo(false);
    tokens.watch(video);
    expect(tokens.token(video)).toBeNull();
  });

  it("stops counting after dispose", () => {
    const tokens = new VideoFrameTokens();
    const { video, present, callbacks } = fakeVideo();
    tokens.watch(video);
    tokens.dispose();
    expect(callbacks.size).toBe(0);
    present();
    expect(tokens.token(video)).toBeNull();
  });
});

describe("IntervalGate", () => {
  it("allows the first call and then one per interval", () => {
    const gate = new IntervalGate(500);
    expect(gate.due(1000)).toBe(true);
    expect(gate.due(1200)).toBe(false);
    expect(gate.due(1500)).toBe(true);
  });
});
