import { describe, expect, it } from "vitest";
import { NativeVideoSync } from "./native-video-sync";

function fixture() {
  const sync = new NativeVideoSync();
  const clock = { seekRevision: 0, loopIteration: 0, rate: 1 };
  const video = { currentTime: 3, muted: true, paused: false, ended: false, seeking: false };
  const sample = (target: number) => sync.rateFor(video, "clip", target, target - 2, clock);
  expect(sample(3)).toBeNull();
  return { clock, video, sample, sync };
}

describe("native playback sync", () => {
  it.each([0.22, -0.22, 0.5, -0.5])("eliminates %s seconds of drift without another seek", delay => {
    const { video, sample, clock } = fixture();
    video.currentTime -= delay;
    // The first alignment lands just as late. Subsequent ticks should
    // correct the difference without continually restarting the decode.
    expect(sample(3)).toBeNull();
    let time = 3;
    const rates: number[] = [];
    for (let i = 0; i < 3 * 60; i++) {
      const rate = sample(time);
      if (rate === null) throw new Error("unnecessary seek");
      rates.push(rate);
      time += 1 / 60;
      video.currentTime += rate / 60;
    }
    expect(Math.min(...rates)).toBeGreaterThanOrEqual(0.75);
    expect(Math.max(...rates)).toBeLessThanOrEqual(1.25);
    expect(rates.at(-1)).toBe(1);
    expect(Math.abs(time - video.currentTime)).toBeLessThanOrEqual(0.03);
    expect(clock.rate).toBe(1);
  });

  it("tries one accurate seek on a fast decoder and recovers if that seek is late", () => {
    const { sample, video } = fixture();
    expect(sample(3.08)).toBe(1);
    expect(sample(3.2)).toBeNull();
    video.currentTime = 3.2;
    expect(sample(3.5)).toBe(1.25);
    video.currentTime = 3.55;
    expect(sample(3.61)).toBe(1.1);
    video.currentTime = 3.64;
    expect(sample(3.66)).toBe(1);
    expect(sample(3.72)).toBe(1);
  });

  it("does not oscillate between rates when the drift crosses 80 ms repeatedly", () => {
    const { sample, video } = fixture();
    expect(sample(3.2)).toBeNull();
    expect(sample(3.21)).toBe(1.25);
    video.currentTime = 3.16;
    expect(sample(3.22)).toBe(1.1);
    expect(sample(3.25)).toBe(1.1);
    video.currentTime = 3.2;
    expect(sample(3.26)).toBe(1.1);
    expect(sample(3.3)).toBe(1.1);
    expect(sample(3.33)).toBe(1.25);
  });

  it("returns to the requested speed immediately after a fast seek", () => {
    const { sample, video } = fixture();
    expect(sample(3.2)).toBeNull();
    video.currentTime = 3.2;
    expect(sample(3.21)).toBe(1);
    // Another hiccup just afterwards uses the existing decoder.
    expect(sample(3.4)).toBe(1.25);
  });

  it("keeps hard alignment for an explicit seek, a loop, a trim, a cut, a gap and a new element", () => {
    const { sample, clock, sync, video } = fixture();
    expect(sample(3.2)).toBeNull();
    expect(sample(3.2)).toBe(1.25);
    clock.seekRevision++;
    expect(sample(3.2)).toBeNull();
    clock.loopIteration++;
    expect(sample(3.21)).toBeNull();
    expect(sync.rateFor(video, "clip", 3.4, 1.22, clock)).toBeNull();
    expect(sync.rateFor(video, "next", 3.41, 1.23, clock)).toBeNull();
    expect(sync.rateFor({ ...video }, "next", 3.42, 1.24, clock)).toBeNull();
    expect(sample(3.5)).toBeNull();
    sync.reset();
    expect(sample(3.6)).toBeNull();
  });

  it("never changes audible, paused, ended or intentionally retimed playback", () => {
    const { sample, clock, video } = fixture();
    video.muted = false;
    expect(sample(3.2)).toBeNull();
    video.muted = true;
    video.paused = true;
    expect(sample(3.3)).toBeNull();
    video.paused = false;
    video.ended = true;
    expect(sample(3.4)).toBeNull();
    video.ended = false;
    clock.rate = 2;
    expect(sample(3.5)).toBeNull();
    clock.rate = 1;
    expect(sample(3.6)).toBeNull();
  });

  it("does not interrupt a pending seek and resets the retry interval on a user jump", () => {
    const { sample, clock, video } = fixture();
    expect(sample(3.2)).toBeNull();
    video.seeking = true;
    expect(sample(3.2)).toBe(1);
    expect(sample(3.5)).toBe(1);
    expect(sample(7.1)).toBe(1);
    expect(sample(7.21)).toBeNull();
    expect(sample(7.25)).toBe(1);
    clock.seekRevision++;
    expect(sample(7.3)).toBeNull();
  });

  it("allows a new alignment after four seconds of persistent severe drift", () => {
    const { sample } = fixture();
    expect(sample(4)).toBeNull();
    expect(sample(4.5)).toBe(1.25);
    expect(sample(7.99)).toBe(1.25);
    expect(sample(8)).toBeNull();
    expect(sample(8.1)).toBe(1.25);
  });
});
