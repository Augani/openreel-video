import { expect, test, type Page } from "@playwright/test";
import type { ProjectState } from "../src/stores/project-store";
import { addFixtureCrossfade } from "./crossfade-fixture";
import { focusEditor, importInput, openEditor, seek } from "./helpers";

interface PlaybackWindow {
  __openreelE2E: {
    project: { getState(): ProjectState };
    renderCache: {
      setEnabled(enabled: boolean): void;
      resetTelemetry(): void;
      getTelemetry(): { entries: Array<{ time: number; source: string }> };
    };
  };
}

async function sampleMonitor(page: Page, playUntil = 0) {
  const handle = await page.waitForFunction(time => {
    const editor = (window as unknown as PlaybackWindow).__openreelE2E;
    const item = editor.renderCache.getTelemetry().entries.at(-1);
    if (time && (!item || item.time < time)) return null;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Program"]')!;
    const ctx = new OffscreenCanvas(100, 60).getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(canvas, 0, 0, 100, 60);
    const pixel = (x: number) => Array.from(ctx.getImageData(x, 26, 1, 1).data).slice(0, 3);
    return { time: item?.time, source: item?.source, inset: pixel(50), outside: pixel(7) };
  }, playUntil, { timeout: 20_000 });
  return handle.jsonValue();
}

for (const kind of ["video", "image"] as const) {
  test(`the ${kind} inset above a crossfade stays visible through the cut`, async ({ page }) => {
    await openEditor(page);
    if (kind === "image") {
      const png = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 360;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#0000ff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.toDataURL().split(",")[1];
      });
      await importInput(page).setInputFiles({ name: "blue.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      await page.getByLabel("Select media blue.png").waitFor();
    }

    const { mediaId: videoId } = await addFixtureCrossfade(page);
    await page.evaluate(async ({ videoId, kind }) => {
      const editor = (window as unknown as PlaybackWindow).__openreelE2E;
      const state = () => editor.project.getState();
      editor.renderCache.setEnabled(false);
      await state().addTrack("video", 0, { trackId: "inset", name: "Inset" });
      const mediaId = kind === "video" ? videoId : state().project.mediaLibrary.items.find(m => m.name === "blue.png")!.id;
      await state().addClip("inset", mediaId, 1);
      const inset = state().project.timeline.tracks.find(t => t.id === "inset")!.clips[0];
      await state().updateClipTransform(inset.id, { scale: { x: 0.4, y: 0.4 } });
    }, { videoId, kind });

    await seek(page, 3.5);
    const paused = await sampleMonitor(page);
    await seek(page, 2.6);
    await focusEditor(page);
    await page.evaluate(() => (window as unknown as PlaybackWindow).__openreelE2E.renderCache.resetTelemetry());
    await page.keyboard.press("Space");
    const during = await sampleMonitor(page, 3.45);
    const after = await sampleMonitor(page, 4.1);
    await page.keyboard.press("Space");
    expect(during.source).toBe("live");
    expect(during.time).toBeLessThan(3.9);
    // Red dissolves into the left grey bar while the inset remains red (video) or blue (still).
    expect(during.outside[2]).toBeGreaterThan(48);
    expect(during.outside[2]).toBeLessThan(182);
    expect(Math.min(...after.outside)).toBeGreaterThan(165);
    for (const { inset } of [paused, during, after]) {
      expect(inset[kind === "video" ? 0 : 2]).toBeGreaterThan(205);
      expect(inset[1]).toBeLessThan(45);
      expect(inset[kind === "video" ? 2 : 0]).toBeLessThan(45);
    }
  });
}
