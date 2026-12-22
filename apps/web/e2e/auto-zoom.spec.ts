import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { E2E_FFMPEG } from "./env";
import { clickClip, clipsOf, readState, redo, seek, settle, undo, waitForPresentedPlayhead } from "./helpers";
import { openEditorWith, type Hook } from "./motion-track-lib";
import { exportTo } from "./motion-track-flow";

function screenRecording(file: string) {
  // A dark application window with two controls that light up in turn.
  const filter = [
    "drawbox=x=0:y=0:w=640:h=26:c=0x3f414b:t=fill",
    "drawbox=x=0:y=26:w=86:h=334:c=0x262836:t=fill",
    "drawbox=x=112:y=60:w=480:h=240:c=0x464857:t=2",
    "drawbox=x=432:y=108:w=36:h=24:c=red:t=fill:enable='gte(t,2)'",
    "drawbox=x=164:y=216:w=36:h=24:c=lime:t=fill:enable='gte(t,4)'",
  ].join(",");
  execFileSync(E2E_FFMPEG, [
    "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x181924:s=640x360:r=30:d=7",
    "-vf", filter, "-an", "-c:v", "libx264", "-g", "15", "-crf", "12", "-pix_fmt", "yuv420p", file,
  ]);
}

function center(pixels: Uint8Array | number[], channel: number) {
  let x = 0, y = 0, n = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + channel] < 160 || pixels[i + 1 - channel] > 85 || pixels[i + 2] > 85) continue;
    x += (i / 4) % 320;
    y += Math.floor(i / 1280);
    n++;
  }
  expect(n).toBeGreaterThan(100);
  return { x: x / n / 320, y: y / n / 180, n };
}

async function monitor(page: Page, time: number, channel: number) {
  await seek(page, time);
  await waitForPresentedPlayhead(page);
  const pixels = await page.evaluate(() => {
    const input = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Program frame"]')!;
    const c = new OffscreenCanvas(320, 180).getContext("2d")!;
    c.drawImage(input, 0, 0, 320, 180);
    return Array.from(c.getImageData(0, 0, 320, 180).data);
  });
  return center(pixels, channel);
}

function exported(file: string, time: number, channel: number) {
  return center(execFileSync(E2E_FFMPEG, [
    "-v", "error", "-ss", String(time), "-i", file, "-vf", "scale=320:180", "-frames:v", "1",
    "-pix_fmt", "rgba", "-f", "rawvideo", "-",
  ]), channel);
}

async function openPanel(page: Page, id: string) {
  await clickClip(page, id);
  await settle(page, 500);
  await page.getByRole("tab", { name: /^AI$/ }).first().click();
  await page.getByRole("button", { name: "Expand Auto Zoom section" }).click();
  const panel = page.locator('[data-section-id="auto-zoom"]');
  const action = (name: string | RegExp) => panel.getByRole("button", { name });
  return { panel, action };
}

test("Auto Zoom finds screen activity, pans, undoes and exports the chosen framing", async ({ page }, info) => {
  test.setTimeout(240_000);
  const file = info.outputPath("buttons.mp4");
  screenRecording(file);
  await openEditorWith(page, file, "buttons.mp4");
  const id = clipsOf(await readState(page), "Main")[0].id;
  const count = () => page.evaluate(clipId => {
    const clip = (window as unknown as { __openreelE2E: Hook }).__openreelE2E.project.getState().getClip(clipId);
    return clip.keyframes.filter((k: { id: string }) => k.id.startsWith("auto-zoom:")).length as number;
  }, id);
  const { panel, action } = await openPanel(page, id);
  await action("Find zoom points").click();
  await expect(action(/Go to zoom at/)).toHaveCount(2, { timeout: 45_000 });
  await expect(panel.locator("canvas")).toBeVisible();
  expect(await count()).toBe(0);
  await action(/Go to zoom at/).last().click();
  await expect(panel.locator("canvas")).toBeVisible();
  await panel.screenshot({ path: info.outputPath("zoom-panel.png") });
  await action("Apply zooms").click();
  await expect(action("Update zooms")).toBeVisible();
  const keys = await count();
  expect(keys).toBeGreaterThanOrEqual(16);
  await undo(page);
  await expect.poll(count).toBe(0);
  await redo(page);
  await expect.poll(count).toBe(keys);
  const targets = [[2.3, 0], [4.3, 1], [6.5, 0]];
  const previews = [];
  for (const [time, channel] of targets) previews.push(await monitor(page, time, channel));
  for (const hit of previews.slice(0, 2)) {
    expect(Math.abs(hit.x - 0.5)).toBeLessThan(0.035);
    expect(Math.abs(hit.y - 0.5)).toBeLessThan(0.035);
    expect(hit.n).toBeGreaterThan(previews[2].n * 2.7);
  }
  expect(previews[2].x).toBeCloseTo(450 / 640, 2);
  const output = info.outputPath("zooms.mp4");
  await exportTo(page, output);
  for (const [i, [time, channel]] of targets.entries()) {
    const result = exported(output, time, channel);
    expect(Math.abs(result.x - previews[i].x)).toBeLessThan(0.02);
    expect(Math.abs(result.y - previews[i].y)).toBeLessThan(0.02);
    expect(result.n / previews[i].n).toBeGreaterThan(0.85);
    expect(result.n / previews[i].n).toBeLessThan(1.15);
  }
});

test("Auto Zoom supports manual targets, keyboard nudges, undo and project recovery", async ({ page }, info) => {
  test.setTimeout(180_000);
  const file = info.outputPath("buttons.mp4");
  screenRecording(file);
  await openEditorWith(page, file, "buttons.mp4");
  const id = clipsOf(await readState(page), "Main")[0].id;
  const saved = () => page.evaluate(clipId => {
    const state = (window as unknown as { __openreelE2E: Hook }).__openreelE2E.project.getState();
    const clip = state.getClip(clipId);
    return { plan: clip.metadata?.autoZoom ?? null, keys: clip.keyframes };
  }, id);
  const { panel, action } = await openPanel(page, id);
  await seek(page, 3);
  await action("Add at playhead").click();
  await expect(panel.locator("canvas")).toBeVisible();
  const picker = action("Choose the zoom target");
  const bounds = (await picker.boundingBox())!;
  await picker.click({ position: { x: bounds.width * 0.65, y: bounds.height * 0.35 } });
  await picker.press("Shift+ArrowRight");
  await picker.press("ArrowDown");
  await expect(panel.getByText("X 70% · Y 36%")).toBeVisible();
  await panel.getByRole("switch", { name: "Smooth motion" }).click();
  await action("Edit Zoom strength value").click();
  const strength = panel.getByRole("textbox", { name: "Zoom strength value" });
  await strength.fill("2.1");
  await strength.press("Enter");
  await seek(page, 1);
  await action("Add at playhead").click();
  await action("Add at playhead").click();
  await expect(action(/Go to zoom at/)).toHaveCount(2);
  await action("Remove zoom point at 0:01.00").click();
  await expect(action(/Go to zoom at/)).toHaveCount(1);
  await action("Apply zooms").click();
  await expect(action("Update zooms")).toBeVisible();
  const applied = await saved();
  expect(applied.plan).toMatchObject({ easing: "linear", zoom: 2.1 });
  expect(applied.plan.points).toHaveLength(1);
  expect(applied.plan.points[0].x).toBeCloseTo(0.7, 2);
  expect(applied.plan.points[0].y).toBeCloseTo(0.36, 2);
  expect(applied.plan.points[0].time).toBe(3);
  expect(applied.keys).toHaveLength(16);
  await action("Remove Auto Zoom").click();
  await expect.poll(saved).toEqual({ plan: null, keys: [] });
  await undo(page);
  await expect.poll(saved).toEqual(applied);
  const projectId = await page.evaluate(async () => {
    const state = (window as unknown as { __openreelE2E: Hook }).__openreelE2E.project.getState();
    await state.forceSave();
    return state.project.id as string;
  });
  await page.reload();
  await page.waitForFunction(() => Boolean((window as unknown as { __openreelE2E?: Hook }).__openreelE2E?.project));
  const recovered = await page.evaluate(async savedId => {
    const store = (window as unknown as { __openreelE2E: Hook }).__openreelE2E.project;
    store.setState({ project: { ...store.getState().project, id: savedId } });
    const saves = await store.getState().checkForRecovery();
    return saves.length > 0 && await store.getState().recoverFromAutoSave(saves[0].id);
  }, projectId);
  expect(recovered).toBe(true);
  expect(await saved()).toEqual(applied);
});
