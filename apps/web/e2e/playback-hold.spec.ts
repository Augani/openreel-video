import { expect, test, type Page } from "@playwright/test";
import type { ProjectState } from "../src/stores/project-store";
import { AUDIO_FIXTURE_PATH } from "./global-setup";
import { clipsOf, focusEditor, openEditor, readState, seek } from "./helpers";

interface MonitorWindow {
  __openreelE2E: {
    project: { getState(): ProjectState; setState(change: Partial<ProjectState>): void };
    renderCache: {
      setEnabled(enabled: boolean): void;
      resetTelemetry(): void;
      getTelemetry(): { entries: Array<{ time: number; source: string }> };
    };
  };
  presentedCopies: number;
}

// Read the actual picture after the compositor logged a frame, independent of playback speed.
async function sample(page: Page, after: number) {
  const result = await page.waitForFunction((after) => {
    const win = window as unknown as MonitorWindow;
    const entries = win.__openreelE2E.renderCache.getTelemetry().entries;
    const last = entries.at(-1);
    if (!last || last.time < after) return null;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Program"]')!;
    const ctx = new OffscreenCanvas(320, 180).getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(canvas, 0, 0, 320, 180);
    const data = ctx.getImageData(0, 0, 320, 180).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 175 && data[i + 1] > 175 && data[i + 2] > 175) ink++;
    }
    return { time: last.time, source: last.source, corner: Array.from(data.slice(0, 3)), ink, copies: win.presentedCopies };
  }, after, { timeout: 20_000 });
  const frame = await result.jsonValue();
  await result.dispose();
  if (!frame) throw new Error("The playback monitor did not paint a frame");
  return frame;
}

test("a layered cut to audio clears the picture, paints captions once and avoids copying every composite", async ({ page }) => {
  await openEditor(page);
  const [main] = clipsOf(await readState(page), "Main");
  await page.locator('input[type="file"]').first().setInputFiles(AUDIO_FIXTURE_PATH);
  await page.getByLabel("Select media tone-4s.wav").waitFor({ timeout: 30_000 });
  await page.evaluate(async (id) => {
    const editor = (window as unknown as MonitorWindow).__openreelE2E;
    const state = () => editor.project.getState();
    editor.renderCache.setEnabled(false);
    const mediaId = state().getClip(id)!.mediaId;
    const sound = state().project.mediaLibrary.items.find(item => item.name === "tone-4s.wav")!;
    const audio = state().project.timeline.tracks.find(track => track.name === "Dialogue")!;
    await state().addClip(audio.id, sound.id, 1.5);
    await state().addTrack("video", 0, { trackId: "inset", name: "Inset" });
    await state().addClip("inset", mediaId, 0);
    const inset = state().project.timeline.tracks.find(track => track.id === "inset")!.clips[0];
    await state().updateClipTransform(inset.id, { scale: { x: 0.3, y: 0.3 } });
    await state().addVideoEffect(inset.id, "glow", { radius: 2, intensity: 0.2 });
    for (const clip of [id, inset.id]) {
      if (!(await state().trimClip(clip, undefined, 3.5)).success) throw new Error("Trim failed");
    }
    await state().setCanvasBackground("color", "#124060");
    const { project } = state();
    const subtitles = [{ id: "cue", text: "Audio continues", startTime: 3.55, endTime: 4.5 }];
    editor.project.setState({ project: { ...project, timeline: { ...project.timeline, subtitles } } });
  }, main.id);
  await seek(page, 2);
  await focusEditor(page);
  await page.evaluate(() => {
    const win = window as unknown as MonitorWindow;
    win.__openreelE2E.renderCache.resetTelemetry();
    win.presentedCopies = 0;
    const monitor = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Program"]')!;
    const presented = new WeakSet<OffscreenCanvas>();
    const ctx = monitor.getContext("2d")!;
    ctx.drawImage = new Proxy(ctx.drawImage, {
      apply(target, receiver, args) {
        if (args[0] instanceof OffscreenCanvas) presented.add(args[0]);
        return Reflect.apply(target, receiver, args);
      },
    });
    window.createImageBitmap = new Proxy(window.createImageBitmap, {
      apply(target, receiver, args) {
        if (presented.has(args[0])) win.presentedCopies++;
        return Reflect.apply(target, receiver, args);
      },
    });
  });
  await page.keyboard.press("Space");
  const picture = await sample(page, 2.35);
  const caption = await sample(page, 3.7);
  const tail = await sample(page, 4.65);
  await page.keyboard.press("Space");
  await test.info().attach("layered-cut", {
    body: JSON.stringify({ picture, caption, tail }),
    contentType: "application/json",
  });
  expect(picture.time).toBeLessThan(3.5);
  expect(picture.source).toBe("live");
  expect(picture.corner[0]).toBeGreaterThan(200);
  expect(caption.time).toBeLessThan(4.5);
  expect(caption.ink).toBeGreaterThan(10);
  expect(caption.corner).toEqual([18, 64, 96]);
  expect(tail.corner).toEqual([18, 64, 96]);
  expect(tail.ink).toBe(0);
  expect(tail.copies).toBe(0);
});
