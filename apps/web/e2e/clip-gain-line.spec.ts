import { expect, test, type Page } from "@playwright/test";
import type { getExportEngine } from "@openreel/core";
import type { useProjectStore } from "../src/stores/project-store";
import type { useTimelineStore } from "../src/stores/timeline-store";
import { clickClip, clipLocator, importInput, openEditor, press, seek, setZoom, settle, undo } from "./helpers";
import { AUDIO_FIXTURE_PATH } from "./global-setup";

/**
 * On-timeline clip gain rubber band, checked in real Chrome:
 *  - Cmd-click on the line adds points; a point drags to a dB value (one undo step per gesture);
 *  - the exported audio follows the line (first quarter at the original level, last quarter 12 dB lower);
 *  - undo removes the points and the export returns to the original level;
 *  - a locked track refuses the edit with the engine's own message;
 *  - the line is opt-in per track and the playhead shortcut adds a keyframe.
 */

interface Hook {
  project: typeof useProjectStore;
  timeline: typeof useTimelineStore;
  audio: { getExportEngine: typeof getExportEngine };
}
declare function E(): Hook;

const TONE = "Select media tone-4s.wav";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { E: () => unknown }).E = () => (window as unknown as { __openreelE2E: unknown }).__openreelE2E;
  });
});

/** Main (picture + its own audio) is muted; the 4 s 330 Hz tone sits on Dialogue at 0. */
async function buildToneClip(page: Page) {
  await openEditor(page);
  await importInput(page).setInputFiles(AUDIO_FIXTURE_PATH);
  await page.getByLabel(TONE).waitFor({ timeout: 30_000 });
  const ids = await page.evaluate(async () => {
    const st = E().project.getState();
    const tracks = st.project.timeline.tracks;
    const item = st.project.mediaLibrary.items.find(m => m.name === "tone-4s.wav");
    const dialogue = tracks.find(t => t.name === "Dialogue");
    const main = tracks.find(t => t.name === "Main");
    if (!item || !dialogue || !main) throw new Error("Missing tone or track");
    const added = await st.addClip(dialogue.id, item.id, 0);
    await st.muteTrack(main.id, true);
    const clip = E().project.getState().project.timeline.tracks.find(t => t.id === dialogue.id)?.clips[0];
    if (!clip) throw new Error("Tone was not added");
    return { ok: added.success, trackId: dialogue.id, clipId: clip.id };
  });
  expect(ids.ok).toBe(true);
  await settle(page, 500);
  return ids;
}

const clipState = (page: Page, clipId: string) =>
  page.evaluate(
    (id) => {
      const clip = E().project.getState().getClip(id);
      if (!clip) throw new Error("Tone clip not found");
      return { volume: clip.volume, points: clip.automation?.volume ?? null };
    },
    clipId,
  );

const historyDepth = (page: Page) =>
  page.evaluate(() => E().project.getState().actionExecutor.getHistory().getUndoStackSize() as number);

const showGainLine = (page: Page, trackId: string, visible = true) =>
  page.evaluate(([id, on]) => E().timeline.getState().setGainLineVisible(id, on), [trackId, visible] as const);

/** Same piecewise scale as clip-gain-geometry: 0 dB at 60 percent height, log below. */
const yFraction = (db: number) => {
  if (db >= 0) return 0.4 * (1 - db / 12);
  return 0.4 + 0.6 * (Math.log(1 + -db / 6) / Math.log(1 + 60 / 6));
};

async function gainBox(page: Page, clipId: string) {
  const svg = clipLocator(page, clipId).locator("[data-clip-gain-line] svg");
  await svg.waitFor({ timeout: 10_000 });
  const box = await svg.boundingBox();
  if (!box) throw new Error("gain line has no box");
  return box;
}

/** Cmd-click the (flat 0 dB) line at a fraction of the clip's width. */
async function cmdClickLine(page: Page, clipId: string, fraction: number) {
  const box = await gainBox(page, clipId);
  await page.keyboard.down("Meta");
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height * yFraction(0));
  await page.keyboard.up("Meta");
  await settle(page, 250);
}

async function dragPointToDb(page: Page, clipId: string, index: number, db: number) {
  const box = await gainBox(page, clipId);
  const dot = await clipLocator(page, clipId).locator(`[data-gain-hit="${index}"]`).boundingBox();
  if (!dot) throw new Error(`point ${index} not found`);
  const x = dot.x + dot.width / 2;
  await page.mouse.move(x, dot.y + dot.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height * yFraction(db), { steps: 12 });
  await page.mouse.up();
  await settle(page, 250);
}

/** Per-channel RMS in the first and last quarters of the four-second WAV. */
async function exportedQuarterLevels(page: Page) {
  const base64 = await page.evaluate(async () => {
    const engine = E().audio.getExportEngine();
    await engine.initialize?.();
    const project = E().project.getState().getFullProject();
    const gen = engine.exportAudio(project, { format: "wav", sampleRate: 48000, bitDepth: 16, channels: 2 });
    let step = await gen.next();
    while (!step.done) step = await gen.next();
    const result = step.value;
    if (!result.success || !result.blob) throw new Error(result.error?.message ?? "export failed");
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  });
  const wav = Buffer.from(base64, "base64");
  const dataAt = wav.indexOf("data", 12, "latin1");
  expect(dataAt).toBeGreaterThan(0);
  const channels = wav.readUInt16LE(22);
  const rate = wav.readUInt32LE(24);
  expect(wav.readUInt16LE(34), "16-bit PCM export").toBe(16);
  const first = dataAt + 8;
  expect(channels).toBe(2);
  const rms = (from: number, to: number, channel = 0) => {
    let sum = 0;
    let n = 0;
    for (let s = Math.floor(from * rate); s < Math.floor(to * rate); s++) {
      const v = wav.readInt16LE(first + (s * channels + channel) * 2) / 32768;
      sum += v * v;
      n++;
    }
    return Math.sqrt(sum / n);
  };
  // Quarters of the 4 s clip, trimmed 50 ms off each edge.
  return {
    first: rms(0.05, 0.95), last: rms(3.05, 3.95),
    firstRight: rms(0.05, 0.95, 1), lastRight: rms(3.05, 3.95, 1),
  };
}

const db = (ratio: number) => 20 * Math.log10(ratio);

test("stereo pan in the inspector moves a tone between channels in the exported WAV", async ({ page }) => {
  const { clipId } = await buildToneClip(page);
  await clickClip(page, clipId);
  await seek(page, 0);
  await page.getByRole("tab", { name: "Audio" }).first().click();
  const key = page.getByRole("button", { name: "Add pan keyframe" });
  const field = page.getByLabel("Pan value", { exact: true });
  const setPan = async (value: string) => {
    await field.click();
    await field.fill(value);
    await field.press("Enter");
    await expect(field).toHaveValue(value);
  };

  await page.getByRole("button", { name: "Add volume keyframe" }).click();
  await key.click();
  await setPan("-1");
  await seek(page, 1);
  await key.click();
  await seek(page, 3);
  await setPan("1");
  await seek(page, 1.5);
  await expect(field).toHaveValue("-0.5");
  const levels = await exportedQuarterLevels(page);
  await test.info().attach("stereo-levels", {
    body: JSON.stringify(levels), contentType: "application/json",
  });
  expect(levels.first).toBeGreaterThan(0.01);
  expect(levels.lastRight).toBeGreaterThan(0.01);
  expect(levels.firstRight / levels.first).toBeLessThan(0.01);
  expect(levels.last / levels.lastRight).toBeLessThan(0.01);

  await undo(page);
  const left = await exportedQuarterLevels(page);
  expect(left.last).toBeGreaterThan(0.01);
  expect(left.lastRight / left.last).toBeLessThan(0.01);
  expect((await clipState(page, clipId)).points).toEqual([{ time: 0, value: 1 }]);
});

test.describe("clip gain rubber band", () => {
  test.describe.configure({ timeout: 240_000 });

  test("is opt-in per track (Show Clip Keyframes) and hidden on short tracks", async ({ page }) => {
    const { trackId, clipId } = await buildToneClip(page);
    await expect(clipLocator(page, clipId).locator("[data-clip-gain-line]")).toHaveCount(0);

    await page.getByRole("group", { name: /Dialogue track/ }).first().click({ button: "right" });
    await page.getByRole("menuitemcheckbox", { name: "Show Clip Keyframes" }).click();
    await expect(clipLocator(page, clipId).locator("[data-clip-gain-line]")).toHaveCount(1);
    await expect(clipLocator(page, clipId).locator('[data-gain-grid="0"]')).toHaveCount(1);

    await page.evaluate((id) => E().timeline.getState().setTrackHeightById(id, 40), trackId);
    await expect(clipLocator(page, clipId).locator("[data-clip-gain-line]")).toHaveCount(0);
    await page.evaluate((id) => E().timeline.getState().setTrackHeightById(id, 64), trackId);
    await expect(clipLocator(page, clipId).locator("[data-clip-gain-line]")).toHaveCount(1);
  });

  test("Cmd-click twice, drag the second point to -12 dB: the export is level in the first quarter and 12 dB lower in the last; undo restores it", async ({ page }) => {
    const { trackId, clipId } = await buildToneClip(page);
    await setZoom(page, 120);
    await showGainLine(page, trackId);

    const original = await exportedQuarterLevels(page);
    expect(original.first).toBeGreaterThan(0.01);
    expect(Math.abs(db(original.last / original.first))).toBeLessThan(0.3);

    const depth0 = await historyDepth(page);
    await cmdClickLine(page, clipId, 0.25);
    expect(await historyDepth(page)).toBe(depth0 + 1);
    await cmdClickLine(page, clipId, 0.5);
    expect(await historyDepth(page)).toBe(depth0 + 2);
    let state = await clipState(page, clipId);
    expect(state.points).toHaveLength(2);
    expect(state.points![0].time).toBeCloseTo(1, 1);
    expect(state.points![1].time).toBeCloseTo(2, 1);
    expect(state.points!.every((p) => Math.abs(p.value - 1) < 1e-6)).toBe(true);

    await dragPointToDb(page, clipId, 1, -12);
    expect(await historyDepth(page), "a drag is one undo step").toBe(depth0 + 3);
    state = await clipState(page, clipId);
    expect(state.points).toHaveLength(2);
    expect(db(state.points![1].value)).toBeGreaterThan(-13.5);
    expect(db(state.points![1].value)).toBeLessThan(-10.5);

    // Play it live for a moment, then export.
    await page.evaluate(() => {
      const t = E().timeline.getState();
      t.seekTo(0.5);
      t.play();
    });
    await settle(page, 1200);
    await page.evaluate(() => E().timeline.getState().pause());

    const edited = await exportedQuarterLevels(page);
    const firstDelta = db(edited.first / original.first);
    const lastDelta = db(edited.last / original.last);
    await test.info().attach("gain-change-db", {
      body: JSON.stringify({ firstDelta, lastDelta }), contentType: "application/json",
    });
    expect(Math.abs(firstDelta)).toBeLessThan(1.5);
    expect(Math.abs(lastDelta - -12)).toBeLessThan(1.5);

    // The inspector's keyframe list sees the same points (it reads the store).
    await clickClip(page, clipId);
    await seek(page, 2);
    await page.getByRole("tab", { name: "Audio" }).first().click();
    await expect(page.getByRole("button", { name: "Remove volume keyframe" })).toBeVisible();

    // Three gestures, three undo steps, back to the original level.
    await undo(page);
    await undo(page);
    await undo(page);
    state = await clipState(page, clipId);
    expect(state.points).toBeNull();
    expect(await historyDepth(page)).toBe(depth0);
    const restored = await exportedQuarterLevels(page);
    expect(Math.abs(db(restored.last / original.last))).toBeLessThan(0.3);
    expect(Math.abs(db(restored.first / original.first))).toBeLessThan(0.3);
  });

  test("a locked track refuses the edit and shows the locked-track message", async ({ page }) => {
    const { trackId, clipId } = await buildToneClip(page);
    await setZoom(page, 120);
    await showGainLine(page, trackId);
    await page.evaluate(async (id) => E().project.getState().lockTrack(id, true), trackId);
    await settle(page, 300);

    const depth = await historyDepth(page);
    await cmdClickLine(page, clipId, 0.5);
    await expect(page.getByText(/is locked/).first()).toBeVisible({ timeout: 5_000 });
    expect((await clipState(page, clipId)).points).toBeNull();
    expect(await historyDepth(page)).toBe(depth);
  });

  test("Alt+G adds a keyframe at the playhead on the selected clip, Alt-click removes a point", async ({ page }) => {
    const { trackId, clipId } = await buildToneClip(page);
    await setZoom(page, 120);
    await showGainLine(page, trackId);
    // Click the top edge of the clip: a click on the line itself adds a point instead of selecting.
    const clipBox = await clipLocator(page, clipId).boundingBox();
    if (!clipBox) throw new Error("clip not visible");
    await page.mouse.click(clipBox.x + clipBox.width / 2, clipBox.y + 3);
    await settle(page, 250);
    expect((await clipState(page, clipId)).points).toBeNull();
    await seek(page, 1.5);
    const playhead = await page.evaluate(() => E().timeline.getState().playheadPosition as number);
    expect(playhead).toBeCloseTo(1.5, 1);
    await press(page, "Alt+g");
    const state = await clipState(page, clipId);
    expect(state.points).toHaveLength(1);
    expect(state.points![0].time).toBeCloseTo(1.5, 1);

    const dot = await clipLocator(page, clipId).locator('[data-gain-hit="0"]').boundingBox();
    if (!dot) throw new Error("point not drawn");
    await page.keyboard.down("Alt");
    await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await page.keyboard.up("Alt");
    await settle(page, 250);
    expect((await clipState(page, clipId)).points).toBeNull();
  });
});

test("the keyframe graph controls stereo pan and gain in the rendered WAV", async ({ page }) => {
  const { clipId } = await buildToneClip(page);
  const accepted = await page.evaluate(id => E().project.getState().updateClipKeyframes(id, [
    { id: "full", time: 0, property: "volume", value: 1, easing: "hold" },
    { id: "left", time: 0, property: "pan", value: -1, easing: "hold" },
    { id: "quiet", time: 2, property: "volume", value: 0.5, easing: "linear" },
    { id: "right", time: 2, property: "pan", value: 1, easing: "linear" },
  ]), clipId);
  expect(accepted).toBeTruthy();
  const levels = await exportedQuarterLevels(page);
  await test.info().attach("graph-levels", {
    body: JSON.stringify(levels), contentType: "application/json",
  });
  expect(levels.first).toBeGreaterThan(0.01);
  expect(levels.firstRight / levels.first).toBeLessThan(0.01);
  expect(levels.last / levels.lastRight).toBeLessThan(0.01);
  expect(db(levels.lastRight / levels.first)).toBeCloseTo(-6.02, 1);
  await undo(page);
  const centered = await exportedQuarterLevels(page);
  expect(centered.first).toBeGreaterThan(0.01);
  expect(centered.lastRight / centered.first).toBeCloseTo(1, 2);
  expect(centered.firstRight / centered.first).toBeCloseTo(1, 2);
});

test("a dense gain line keeps every vertex and Alt-click removes only the nearest point", async ({ page }) => {
  const { clipId, trackId } = await buildToneClip(page);
  const count = 15_001;
  const result = await page.evaluate(async ({ clipId, count }) => {
    const points = Array.from({ length: count }, (_, i) => ({ time: i * 4 / (count - 1), value: 1 }));
    const action = await E().project.getState().executeAction({
      id: crypto.randomUUID(), timestamp: Date.now(), type: "audio/addAutomation", params: { clipId, points },
    });
    return action.success;
  }, { clipId, count });
  expect(result).toBe(true);
  await showGainLine(page, trackId);
  const svg = clipLocator(page, clipId).locator("[data-clip-gain-line] svg");
  await expect(svg.locator("[data-gain-handles]")).toHaveCount(1);
  expect(await svg.locator("*").count()).toBeLessThan(20);
  const vertices = () => svg.locator("[data-gain-curve]").evaluate(el =>
    el.getAttribute("points")?.trim().split(" ").length);
  expect(await vertices()).toBe(count);

  const box = await gainBox(page, clipId);
  const x = Math.round(box.x + box.width / 2);
  const index = Math.round((x - box.x) / box.width * (count - 1));
  const around = () => page.evaluate(({ clipId, index }) => {
    const points = E().project.getState().getClip(clipId)?.automation?.volume;
    return { length: points?.length, time: points?.[index]?.time };
  }, { clipId, index });
  const before = await around();
  expect(before).toEqual({ length: count, time: index * 4 / (count - 1) });
  await page.keyboard.down("Alt");
  await page.mouse.click(x, box.y + box.height * yFraction(0));
  await page.keyboard.up("Alt");
  await expect.poll(around).toEqual({ length: count - 1, time: (index + 1) * 4 / (count - 1) });
  await expect.poll(vertices).toBe(count - 1);
  await undo(page);
  await expect.poll(around).toEqual(before);
  await expect.poll(vertices).toBe(count);
});
