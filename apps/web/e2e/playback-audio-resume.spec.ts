import { expect, test } from "@playwright/test";
import { openEditor, seek } from "./helpers";
import type { useProjectStore } from "../src/stores/project-store";
import type { useTimelineStore } from "../src/stores/timeline-store";

interface TestWindow {
  contexts: AudioContext[];
  __openreelE2E: {
    project: typeof useProjectStore;
    timeline: typeof useTimelineStore;
    playbackEvents(): { kind: string }[];
  };
}

test("a late audio resume cannot stop a newer multi-track playback", async ({ page }) => {
  // Suspend the editor's own audio device, then let the browser resume
  // it but hold the promise that confirms it. A second Play must own
  // playback even when the first request finally returns.
  await page.addInitScript(() => {
    const probe = window as unknown as TestWindow;
    probe.contexts = [];
    window.AudioContext = new Proxy(window.AudioContext, {
      construct(target, args, newTarget) {
        const context = Reflect.construct(target, args, newTarget);
        probe.contexts.push(context);
        return context;
      },
    });
  });
  await openEditor(page);
  await page.evaluate(() => {
    const { project: store } = (window as unknown as TestWindow).__openreelE2E;
    const { project } = store.getState();
    const main = project.timeline.tracks.find(t => t.name === "Main")!;
    const bottom = {
      ...main.clips[0], trackId: "second", id: "bottom",
      linkedClipId: undefined, linkGroupId: undefined,
    };
    const copy = { ...main, id: "second", name: "Layer 2", clips: [bottom] };
    store.setState({ project: {
      ...project,
      timeline: { ...project.timeline, tracks: [...project.timeline.tracks, copy] },
    } });
  });
  await seek(page, 1);
  const probe = await page.evaluateHandle(async () => {
    const { contexts, __openreelE2E: hook } = window as unknown as TestWindow;
    const timeline = hook.timeline.getState;
    await Promise.all(contexts.filter(c => c.state === "running").map(c => c.suspend()));
    const original = AudioContext.prototype.resume;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let waiting = false;
    const before = hook.playbackEvents().length;
    AudioContext.prototype.resume = async function () {
      await original.call(this);
      if (waiting) return;
      waiting = true;
      await gate;
    };
    const events = () => hook.playbackEvents().slice(before).map(e => e.kind);
    timeline().play();
    return {
      waiting: () => waiting,
      events,
      starts: () => events().filter(e => e === "loop-armed").length,
      pause: () => timeline().pause(),
      play: () => timeline().play(),
      release,
      position: () => timeline().playheadPosition,
      restore: () => {
        release();
        AudioContext.prototype.resume = original;
        timeline().pause();
      },
    };
  });
  try {
    await expect.poll(() => probe.evaluate(p => p.waiting())).toBe(true);
    await probe.evaluate(p => p.pause());
    await expect.poll(() => probe.evaluate(p => p.events().includes("effect-cleanup"))).toBe(true);
    await probe.evaluate(p => p.play());
    await expect.poll(() => probe.evaluate(p => p.starts())).toBe(1);
    const position = await probe.evaluate(p => p.position());
    await probe.evaluate(async p => {
      p.release();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(await probe.evaluate(p => p.starts())).toBe(1);
    await expect.poll(() => probe.evaluate(p => p.position())).toBeGreaterThan(position + 0.1);
  } finally {
    await probe.evaluate(p => p.restore());
    await probe.dispose();
  }
});
