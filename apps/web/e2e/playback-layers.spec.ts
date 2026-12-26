import { expect, test } from "@playwright/test";
import type { ProjectState } from "../src/stores/project-store";
import { clipsOf, focusEditor, FPS, openEditor, readState, seek } from "./helpers";

interface PlaybackWindow {
  __openreelE2E: {
    project: { getState(): ProjectState };
    renderCache: {
      setEnabled(enabled: boolean): void;
      resetTelemetry(): void;
      getTelemetry(): { entries: Array<{ time: number; source: string }> };
    };
    memoryGovernor(): { decoders: number };
  };
}

test("two layers of the same video play at independent source times and close on pause", async ({ page }) => {
  await openEditor(page);
  const [main] = clipsOf(await readState(page), "Main");
  const initial = await page.evaluate(async id => {
    const editor = (window as unknown as PlaybackWindow).__openreelE2E;
    const state = () => editor.project.getState();
    editor.renderCache.setEnabled(false);
    const clip = state().getClip(id)!;
    const trackId = "delayed-inset";
    await state().addTrack("video", 0, { trackId, name: "Inset" });
    await state().addClip(trackId, clip.mediaId, 2);
    const inset = state().project.timeline.tracks.find(t => t.id === trackId)!.clips[0];
    await state().updateClipTransform(inset.id, { scale: { x: 0.4, y: 0.4 }, opacity: 0.5 });
    // An effect on the inset takes the layered compositor path instead of single-video playback.
    await state().addVideoEffect(inset.id, "glow", { radius: 2, intensity: 0.2 });
    return editor.memoryGovernor().decoders;
  }, main.id);

  await seek(page, 1.5);
  await focusEditor(page);
  await page.evaluate(() => (window as unknown as PlaybackWindow).__openreelE2E.renderCache.resetTelemetry());
  await page.keyboard.press("Space");

  // At 4–6 s the main clip shows SMPTE bars and its delayed copy shows the red scene at 2–4 s.
  // Sample a frame the monitor has actually painted, independent of how fast this machine renders.
  const handle = await page.waitForFunction(() => {
    const editor = (window as unknown as PlaybackWindow).__openreelE2E;
    const { entries } = editor.renderCache.getTelemetry();
    const last = entries.at(-1);
    if (!last || last.time < 4.1) return null;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Program"]')!;
    const ctx = new OffscreenCanvas(100, 60).getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(canvas, 0, 0, 100, 60);
    const pixel = (x: number) => Array.from(ctx.getImageData(x, 26, 1, 1).data).slice(0, 3);
    return { entries, time: last.time, inset: pixel(50), outside: pixel(7), decoders: editor.memoryGovernor().decoders };
  }, undefined, { timeout: 20_000 });
  await page.keyboard.press("Space");
  const snapshot = await handle.jsonValue();
  expect(snapshot.time).toBeLessThan(6);
  expect(snapshot.decoders).toBeGreaterThanOrEqual(initial + 2);
  // Half-opacity red over green. Squaring the opacity would leave only one quarter red.
  expect(snapshot.inset[0]).toBeGreaterThan(102);
  expect(snapshot.inset[0]).toBeLessThan(151);
  expect(snapshot.inset[1]).toBeGreaterThan(53);
  expect(snapshot.inset[2]).toBeLessThan(48);
  expect(Math.min(...snapshot.outside)).toBeGreaterThan(110);
  expect(snapshot.entries.every(e => e.source === "live")).toBe(true);
  const frames = snapshot.entries.map(e => Math.floor(e.time * FPS + 1e-6));
  expect(new Set(frames).size).toBe(frames.length);
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as PlaybackWindow).__openreelE2E.memoryGovernor().decoders,
  )).toBe(initial);
});
