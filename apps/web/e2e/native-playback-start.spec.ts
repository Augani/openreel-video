import { expect, test, type Page } from "@playwright/test";
import type { useEngineStore } from "../src/stores/engine-store";
import type { useProjectStore } from "../src/stores/project-store";
import type { useTimelineStore } from "../src/stores/timeline-store";
import { openEditor, seek } from "./helpers";

test("a background waveform cannot start another renderer or distort the native drop counter", async ({ page }) => {
  await openEditor(page);
  const probe = await page.evaluateHandle(() => {
    const hook = (window as unknown as {
      __openreelE2E: {
        engine: typeof useEngineStore;
        project: typeof useProjectStore;
        timeline: typeof useTimelineStore;
        playbackEvents(): { kind: string }[];
      };
    }).__openreelE2E;
    const timeline = hook.timeline.getState;
    const controller = hook.engine.getState().playbackController!;
    const starts = () => hook.playbackEvents().filter(e => e.kind === "native-started").length;
    const initial = starts();
    // Only replace the browser's lifetime counter. Playback, the shared
    // clock, the project subscription and the monitor are all real.
    const { getVideoPlaybackQuality } = HTMLVideoElement.prototype;
    let total = 12;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
      return Object.defineProperty(getVideoPlaybackQuality.call(this), "droppedVideoFrames", { value: total });
    };
    timeline().play();
    return {
      starts: () => starts() - initial,
      position: () => timeline().playheadPosition,
      waveform: () => {
        total += 2;
        const { project } = hook.project.getState();
        const items = project.mediaLibrary.items.map(item => ({ ...item, waveformData: new Float32Array(64) }));
        hook.project.setState({ project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } });
        return controller.isPlaying();
      },
      pause: () => timeline().pause(),
      resume: () => timeline().play(),
      restore: () => {
        timeline().pause();
        HTMLVideoElement.prototype.getVideoPlaybackQuality = getVideoPlaybackQuality;
      },
    };
  });
  try {
    await expect.poll(() => probe.evaluate(p => p.starts())).toBe(1);
    const position = await probe.evaluate(p => p.position());
    expect(await probe.evaluate(p => p.waveform())).toBe(false);
    await expect.poll(() => probe.evaluate(p => p.position())).toBeGreaterThan(position + 0.35);
    await expect(page.getByTestId("dropped-frame-count")).toHaveText("2");
    expect(await probe.evaluate(p => p.starts())).toBe(1);
    await probe.evaluate(p => p.pause());
    await expect(page.getByTestId("dropped-frame-count")).toHaveText("2");
    await probe.evaluate(p => p.resume());
    await expect.poll(() => probe.evaluate(p => p.starts())).toBe(2);
    await expect(page.getByTestId("dropped-frame-count")).toHaveText("0");
  } finally {
    await probe.evaluate(p => p.restore());
    await probe.dispose();
  }
});

test("a short decoder delay recovers without repeated seeks or changing the edit speed", async ({ page }) => {
  await openEditor(page);
  const probe = await page.evaluateHandle(() => {
    const hook = (window as unknown as {
      __openreelE2E: { engine: typeof useEngineStore; timeline: typeof useTimelineStore };
    }).__openreelE2E;
    const timeline = hook.timeline.getState;
    const clock = hook.engine.getState().playbackController!.getMasterClock();
    const { play } = HTMLVideoElement.prototype;
    const active: { video?: HTMLVideoElement } = {};
    let origin = 0;
    let seeks = 0;
    let peakRate = 1;
    const rateChanged = () => { peakRate = Math.max(peakRate, active.video!.playbackRate); };
    HTMLVideoElement.prototype.play = function () {
      if (this.muted) active.video ??= this;
      return play.call(this);
    };
    timeline().play();
    return {
      ready: () => !!active.video && !active.video.paused && active.video.currentTime > 0.65 && clock.isPlaying,
      delay() {
        // Move only the muted preview. Model a slow GOP by making every
        // corrective seek land 160 ms behind the clock. The next frame
        // still comes from the real video element.
        const target = active.video!;
        origin = clock.currentTime;
        target.addEventListener("ratechange", rateChanged);
        target.currentTime -= 0.22;
        const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
        Object.defineProperty(target, "currentTime", {
          ...descriptor,
          set(time: number) {
            seeks++;
            descriptor.set!.call(target, Math.max(0, time - 0.16));
          },
        });
      },
      recovered: () => {
        const { video } = active;
        return !!video && !video.paused && !video.seeking && video.playbackRate === 1 &&
          clock.currentTime > origin + 0.35 && Math.abs(clock.currentTime - video.currentTime) < 0.08;
      },
      stats: () => ({ seeks, peakRate, clock: clock.rate, timeline: timeline().playbackRate }),
      restore() {
        timeline().pause();
        HTMLVideoElement.prototype.play = play;
        active.video?.removeEventListener("ratechange", rateChanged);
        if (active.video) Reflect.deleteProperty(active.video, "currentTime");
      },
    };
  });
  try {
    await expect.poll(() => probe.evaluate(p => p.ready())).toBe(true);
    await probe.evaluate(p => p.delay());
    await expect.poll(() => probe.evaluate(p => p.recovered())).toBe(true);
    const stats = await probe.evaluate(p => p.stats());
    expect(stats.seeks).toBeLessThanOrEqual(1);
    expect(stats.peakRate).toBeGreaterThan(1);
    expect(stats.peakRate).toBeLessThanOrEqual(1.25);
    expect(stats.clock).toBe(1);
    expect(stats.timeline).toBe(1);
  } finally {
    await probe.evaluate(p => p.restore());
    await probe.dispose();
  }
});

test("pause and resume while the first native play is still pending", async ({ page }) => {
  await openEditor(page);
  await seek(page, 1);
  // A media element can already be playing when its play() promise
  // resolves. Hold that confirmation so the pause always lands in the gap.
  const probe = await page.evaluateHandle(() => {
    const { play } = HTMLVideoElement.prototype;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const first: { video?: HTMLVideoElement; waiting: boolean } = { waiting: false };
    HTMLVideoElement.prototype.play = async function () {
      if (first.video) return play.call(this);
      first.video = this;
      await play.call(this);
      first.waiting = true;
      await barrier;
    };
    const hook = (window as unknown as {
      __openreelE2E: { timeline: typeof useTimelineStore; playbackEvents(): { kind: string }[] };
    }).__openreelE2E;
    const timeline = hook.timeline.getState;
    const starts = () => hook.playbackEvents().filter(e => e.kind === "native-started").length;
    const initial = starts();
    timeline().play();
    return {
      waiting: () => first.waiting && !first.video?.paused,
      pause: () => timeline().pause(),
      paused: () => first.video?.paused && !first.video.ended,
      play: () => timeline().play(),
      position: () => timeline().playheadPosition,
      starts: () => starts() - initial,
      release,
      restore: () => {
        HTMLVideoElement.prototype.play = play;
        release();
        timeline().pause();
      },
    };
  });
  try {
    await expect.poll(() => probe.evaluate(p => p.waiting())).toBe(true);
    await probe.evaluate(p => p.pause());
    await expect.poll(() => probe.evaluate(p => p.paused()), { timeout: 2500 }).toBe(true);
    await probe.evaluate(p => p.play());
    await expect.poll(() => probe.evaluate(p => p.starts())).toBe(1);
    const resumed = await probe.evaluate(p => p.position());
    await probe.evaluate(p => p.release());
    await expect.poll(() => probe.evaluate(p => p.position())).toBeGreaterThan(resumed + 0.1);
    expect(await probe.evaluate(p => p.starts())).toBe(1);
  } finally {
    await probe.evaluate(p => p.restore());
    await probe.dispose();
  }
});

async function checkStillPlayback(page: Page, multiTrack: boolean) {
  await openEditor(page);
  await page.evaluate(async multiTrack => {
    const { project: store } = (window as unknown as {
      __openreelE2E: { project: typeof useProjectStore };
    }).__openreelE2E;
    const { project } = store.getState();
    const main = project.timeline.tracks.find(t => t.name === "Main")!;
    const prototype = main.clips[0];
    const source = project.mediaLibrary.items.find(item => item.id === prototype.mediaId)!;
    const picture = async (id: string, color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 320, 180);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), "image/png"));
      const name = id + ".png";
      return {
        ...source, id, name, type: "image" as const, thumbnailUrl: null,
        blob: new File([blob], name, { type: "image/png" }),
        metadata: { ...source.metadata, codec: "png", hasAudio: false, width: 320, height: 180 },
      };
    };
    const media = await Promise.all([
      picture("green", "#00ff00"), picture("blue", "#0000ff"),
      picture("backdrop", "#00ffff"), picture("distant", "#ffffff"),
    ]);
    const clip = (trackId: string, id: string, startTime: number, duration: number) => ({
      ...prototype, id, trackId, mediaId: id, startTime, duration, inPoint: 0, outPoint: duration,
      linkedClipId: undefined, linkGroupId: undefined,
    });
    // Between 2 and 4 s the video fixture is solid red. Leave a gap in
    // the foreground to check that the lower layer stays below the video.
    const front = { ...main, name: "Foreground", id: "front", clips: [
      clip("front", "green", 1.5, 1.1), clip("front", "blue", 3.25, 1), clip("front", "distant", 30, 1),
    ] };
    const back = { ...main, name: "Background", id: "back", clips: [clip("back", "backdrop", 1, 7)] };
    // Two simultaneous videos force the layered compositor.
    const camera = {
      ...main, id: "camera", name: "Camera B",
      clips: [{ ...prototype, id: "angle", trackId: "camera", linkedClipId: undefined, linkGroupId: undefined }],
    };
    const tracks = [front, ...project.timeline.tracks, ...(multiTrack ? [camera] : []), back];
    store.setState({ project: {
      ...project,
      timeline: { ...project.timeline, tracks },
      mediaLibrary: { ...project.mediaLibrary, items: [...project.mediaLibrary.items, ...media] },
    } });
  }, multiTrack);
  await seek(page, 2);
  const result = await page.evaluate(async started => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Program frame"]')!;
    const ctx = canvas.getContext("2d")!;
    const center = () => Array.from(ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data)
      .slice(0, 3).map(value => Number(value > 128)).join("");
    const hook = (window as unknown as {
      __openreelE2E: { timeline: typeof useTimelineStore; playbackEvents(): { kind: string }[] };
    }).__openreelE2E;
    const timeline = hook.timeline.getState;
    const starts = () => hook.playbackEvents().filter(e => e.kind === started).length;
    const before = starts();
    const original = window.createImageBitmap;
    const decoded: string[] = [];
    window.createImageBitmap = ((...args: Parameters<typeof original>) => {
      if (args[0] instanceof File) decoded.push(args[0].name);
      return original.apply(window, args);
    }) as typeof original;
    const colors = [center()];
    try {
      const deadline = performance.now() + 10000;
      timeline().play();
      for (const time of [2.2, 2.85, 3.5]) {
        while (timeline().playheadPosition < time && performance.now() < deadline) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        colors.push(center());
      }
      return { starts: starts() - before, colors, decoded };
    } finally {
      timeline().pause();
      window.createImageBitmap = original;
    }
  }, multiTrack ? "loop-armed" : "native-started");
  expect(result.starts).toBe(1);
  expect(result.colors).toEqual(["010", "010", "100", "001"]);
  expect(result.decoded).toContain("blue.png");
  expect(result.decoded).not.toContain("distant.png");
}

test("native playback keeps stills in track order without decoding distant photos", async ({ page }) => {
  await checkStillPlayback(page, false);
});

test("multi-track playback keeps stills in track order without decoding distant photos", async ({ page }) => {
  await checkStillPlayback(page, true);
});
