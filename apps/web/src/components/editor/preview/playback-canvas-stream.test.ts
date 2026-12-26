import type { WrappedCanvas } from "mediabunny";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaybackCanvasStream } from "./playback-canvas-stream";
import { FrameDecodeTimeoutError, withDecodeDeadline } from "./decode-deadline";

const frame = (timestamp: number): WrappedCanvas => ({
  canvas: document.createElement("canvas"), timestamp, duration: 1 / 30,
});

function sample(timestamp: number) {
  return { timestamp, duration: 1 / 30, drawWithFit: vi.fn(), close: vi.fn() };
}

function fixture(times: number[]) {
  const issued: ReturnType<typeof sample>[] = [];
  const starts: number[] = [];
  const closed = vi.fn();
  const canReadAhead = vi.fn(() => true);
  const getCanvas = vi.fn(async (time: number) => {
    const at = times.filter(t => t <= time).at(-1);
    return at === undefined ? null : frame(at);
  });
  async function* samples(start: number) {
    starts.push(start);
    try {
      for (let i = 0; i < times.length; i++) {
        if (times[i + 1] <= start) continue;
        const value = sample(times[i]);
        issued.push(value);
        yield value;
      }
    } finally {
      closed();
    }
  }
  const stream = new PlaybackCanvasStream({ samples, getCanvas, canReadAhead }, 320, 180);
  return { stream, issued, starts, closed, getCanvas, canReadAhead };
}

describe("PlaybackCanvasStream", () => {
  const ctx = { resetTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), fillStyle: "" };
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => ctx) as unknown as HTMLCanvasElement["getContext"],
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("uses presentation time across gaps, including a held final frame", async () => {
    const { stream, starts, getCanvas, issued } = fixture([0.04, 0.08, 0.21, 0.31, 0.385]);
    const result = [];
    for (const time of [0, 0.04, 0.07, 0.12, 0.12, 0.20, 0.30, 0.31, 0.385, 0.47]) {
      result.push((await stream.getCanvas(time))?.timestamp);
    }
    expect(result).toEqual([undefined, 0.04, 0.04, 0.08, 0.08, 0.08, 0.21, 0.31, 0.385, 0.385]);
    expect(starts).toEqual([0]);
    expect(getCanvas).not.toHaveBeenCalled();
    stream.dispose();
    for (const value of issued) {
      expect(value.drawWithFit).toHaveBeenCalledOnce();
      expect(value.close).toHaveBeenCalledOnce();
    }
  });

  it("discards unseen high-rate samples and retains only the next decoded sample", async () => {
    const { stream, issued } = fixture([0, 1 / 60, 2 / 60, 3 / 60, 4 / 60, 5 / 60]);
    const first = await stream.getCanvas(0);
    const second = await stream.getCanvas(1 / 30);
    const third = await stream.getCanvas(2 / 30);
    expect(first?.canvas).toMatchObject({ width: 320, height: 180 });
    expect(second?.canvas).not.toBe(first?.canvas);
    expect(third?.canvas).toBe(first?.canvas);
    expect(issued.map(s => s.drawWithFit.mock.calls.length)).toEqual([1, 0, 1, 0, 1, 0]);
    expect(issued.map(s => s.close.mock.calls.length)).toEqual([1, 1, 1, 1, 1, 0]);
    stream.dispose();
    stream.dispose();
    for (const value of issued) expect(value.close).toHaveBeenCalledOnce();
  });

  it("reopens at a distant cut, closes the old cursor and seeks backwards without draining it", async () => {
    const { stream, starts, closed, getCanvas, issued } = fixture([0, 0.1, 1, 3, 3.2, 4]);
    expect((await stream.getCanvas(0.05))?.timestamp).toBe(0);
    expect((await stream.getCanvas(3.22))?.timestamp).toBe(3.2);
    expect((await stream.getCanvas(0.1))?.timestamp).toBe(0.1);
    expect((await stream.getCanvas(0.15))?.timestamp).toBe(0.1);
    expect(starts).toEqual([0.05, 3.22, 0.15]);
    expect(getCanvas).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(2);
    stream.dispose();
    await Promise.resolve();
    expect(closed).toHaveBeenCalledTimes(3);
    expect(await stream.getCanvas(0.2)).toBeNull();
    for (const value of issued) expect(value.close).toHaveBeenCalledOnce();
  });

  it("serializes warm-up and real reads, and reuses a repeated frame", async () => {
    const { stream, starts } = fixture([0, 0.1, 0.2, 0.3]);
    const reads = await Promise.all([0, 0.11, 0.12, 0.2].map(t => stream.getCanvas(t)));
    expect(reads.map(f => f?.timestamp)).toEqual([0, 0.1, 0.1, 0.2]);
    expect(reads[1]).toBe(reads[2]);
    expect(starts).toEqual([0]);
    stream.dispose();
  });

  it("releases the decoder queue when read-ahead is disabled mid-clip", async () => {
    const { stream, issued, getCanvas, canReadAhead, closed } = fixture([0, 0.1, 0.2]);
    await stream.getCanvas(0);
    canReadAhead.mockReturnValue(false);
    expect((await stream.getCanvas(0.13))?.timestamp).toBe(0.1);
    expect(getCanvas).toHaveBeenCalledWith(0.13);
    expect(closed).toHaveBeenCalledOnce();
    for (const value of issued) expect(value.close).toHaveBeenCalledOnce();
    stream.dispose();
  });

  it.each(["decoder", "canvas"])("recovers the same frame after a %s failure and closes its samples", async (failure) => {
    const value = sample(0);
    const next = sample(0.5);
    const getCanvas = vi.fn(async (time: number) => frame(time));
    const samples = vi.fn(async function* () {
      yield value;
      if (failure === "decoder") throw new Error("stream failed");
      yield next;
    });
    if (failure === "canvas") value.drawWithFit.mockImplementation(() => { throw new Error("draw failed"); });
    const stream = new PlaybackCanvasStream({ samples, getCanvas, canReadAhead: () => true }, 320, 180);
    expect((await stream.getCanvas(0.2))?.timestamp).toBe(0.2);
    expect((await stream.getCanvas(0.3))?.timestamp).toBe(0.3);
    expect(samples).toHaveBeenCalledOnce();
    expect(getCanvas).toHaveBeenCalledTimes(2);
    expect(value.close).toHaveBeenCalledOnce();
    if (failure === "canvas") expect(next.close).toHaveBeenCalledOnce();
    stream.dispose();
  });

  it("uses an alpha-enabled surface with an opaque background on Firefox", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Firefox/157.0");
    const { stream } = fixture([0]);
    await stream.getCanvas(0);
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledWith("2d", { alpha: true });
    expect(ctx.fillStyle).toBe("black");
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 320, 180);
    stream.dispose();
  });

  it("drops queued reads and closes a late sample after a warm-up deadline", async () => {
    vi.useFakeTimers();
    let complete!: () => void;
    const gate = new Promise<void>(resolve => { complete = resolve; });
    const value = sample(0);
    const getCanvas = vi.fn(async () => frame(0));
    const stream = new PlaybackCanvasStream({
      async *samples() { await gate; yield value; },
      getCanvas, canReadAhead: () => true,
    }, 320, 180);
    const first = stream.getCanvas(0);
    const second = stream.getCanvas(0.1);
    const timeout = withDecodeDeadline(first, 50).catch(error => error);
    await vi.advanceTimersByTimeAsync(50);
    expect(await timeout).toBeInstanceOf(FrameDecodeTimeoutError);
    stream.dispose();
    complete();
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(value.close).toHaveBeenCalledOnce();
    expect(getCanvas).not.toHaveBeenCalled();
  });
});
