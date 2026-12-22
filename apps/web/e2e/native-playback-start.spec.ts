import { expect, test } from "@playwright/test";
import type { useTimelineStore } from "../src/stores/timeline-store";
import { openEditor, seek } from "./helpers";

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
