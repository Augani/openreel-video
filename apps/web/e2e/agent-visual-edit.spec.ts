import { expect, test } from "@playwright/test";
import { openEditor, readState } from "./helpers";

test("mobile web links to native apps without starting the editor", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" });
  try {
    await page.goto("/#composition=123");
    await expect(page.getByRole("link", { name: "App Store" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Google Play" })).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByRole("heading", { name: /Edit on a computer/ })).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
  } finally { await page.close(); }
});

test("a compatible model sees source and draft pixels, then the whole edit undoes", async ({ page }) => {
  await openEditor(page);
  const before = await readState(page);
  const clipId = before.tracks.find(t => t.name === "Main")!.clips[0].id;
  const mediaId = await page.evaluate(() => {
    const api = (window as any).__openreelE2E;
    api.aiConnection.getState().configure({ provider: "compatible", model: "fixture", baseUrl: "https://fixture.invalid/v1" });
    return api.project.getState().project.mediaLibrary.items[0].id as string;
  });
  const calls: [string, Record<string, unknown>][] = [
    ["inspect_frames", { mediaId, frames: [90, 0] }],
    ["add_media_overlay", { mediaId, startTime: 2, duration: 2, scale: 0.35, position: "top-right" }],
    ["create_text_clip", { clip: { text: "DRAFT", startTime: 2, duration: 2 } }],
    ["create_custom_effect", { clipId, name: "Mono", steps: [{ type: "saturation", params: { value: 0 } }] }],
    ["inspect_frames", { times: [3], compareEffects: true }],
    ["inspect_frames", { times: [0], includeImage: false }],
    ["list_overlays", { timeSec: 3, visibleOnly: true }],
    ["update_text_clip", { updates: { text: "FINAL" } }],
    ["list_overlays", { kind: "text" }],
  ];
  let i = 0;
  let receivedImages = 0;
  await page.route("https://fixture.invalid/v1/chat/completions", async route => {
    const { messages } = route.request().postDataJSON();
    receivedImages = messages.flatMap((m: any) => Array.isArray(m.content) ? m.content : [])
      .filter((b: any) => b.image_url?.url?.startsWith("data:image/jpeg;base64,")).length;
    const call = calls[i++];
    if (call?.[0] === "update_text_clip") {
      // Edit the ID returned to the compatible model, without accessing the store.
      const listed = JSON.parse(messages.at(-1).content);
      call[1] = { ...call[1], clipId: listed.data.textClips[0].id };
    }
    const message = call ? { role: "assistant", content: null, tool_calls: [{
      id: "call" + i, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) },
    }] } : { role: "assistant", content: "Checked." };
    await route.fulfill({ json: { choices: [{ message, finish_reason: call ? "tool_calls" : "stop" }] } });
  });
  const outcome = await page.evaluate(async () => {
    const api = (window as any).__openreelE2E;
    await api.chat.getState().send("Make a picture-in-picture edit and verify it.");
    const state = api.chat.getState();
    const results = state.messages.at(-1).toolCalls.map((c: any) => c.result);
    const pixels = [];
    for (const result of results) {
      if (!result?.image) continue;
      const image = new Image();
      image.src = result.image.dataUrl;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      // The fixture at 3s is red. Stay clear of the title and upper-right inset.
      pixels.push([0.25, 1.25].map(x => [...ctx.getImageData(Math.floor(result.data.width*x),
        Math.floor(result.data.height*0.7), 1, 1).data].slice(0, 3)));
    }
    return {
      committed: state.lastTurnCommitted, error: state.error, pixels,
      errors: results.filter((r: any) => !r?.ok).map((r: any) => r?.error),
      draftTitles: results[6]?.data?.textClips, revisedTitles: results[8]?.data?.textClips,
      samples: results[4]?.data?.samples, presets: api.project.getState().project.effectPresets?.length,
    };
  });
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ committed: true, errors: [], presets: 1 });
  expect(receivedImages).toBe(2);
  expect(outcome.samples[1].overlayIds).toHaveLength(1);
  const id = outcome.samples[1].overlayIds[0];
  expect(outcome.draftTitles).toMatchObject([{ id, text: "DRAFT", startSec: 2, endSec: 4 }]);
  expect(outcome.revisedTitles).toMatchObject([{ id, text: "FINAL", startSec: 2, endSec: 4 }]);
  expect(outcome.samples[1].clipIds).toHaveLength(2);
  expect(outcome.samples[1].meanRgbChange).toBeGreaterThan(30);
  for (const [red, green] of [outcome.pixels[0][0], outcome.pixels[1][0]]) {
    expect(red).toBeGreaterThan(200);
    expect(green).toBeLessThan(30);
  }
  const graded = outcome.pixels[1][1];
  expect(Math.max(...graded) - Math.min(...graded)).toBeLessThan(10);
  expect((await readState(page)).playhead).toBe(before.playhead);
  const afterUndo = await page.evaluate(async () => {
    const api = (window as any).__openreelE2E;
    await api.chat.getState().undoLastTurn();
    const project = api.project.getState().getFullProject();
    return [project.textClips.length, project.effectPresets?.length ?? 0];
  });
  expect(afterUndo).toEqual([0, 0]);
  // A new turn with image sharing switched off gets measurements even when
  // the model explicitly asks for images. Prior images must stay out too.
  calls.push(["inspect_frames", { times: [3], includeImage: true }]);
  i = calls.length - 1;
  const second = await page.evaluate(async () => {
    const api = (window as any).__openreelE2E;
    api.settings.getState().setAgentFrameImages(false);
    await api.chat.getState().send("Inspect the clip again.");
    const result = api.chat.getState().messages.at(-1).toolCalls[0].result;
    return { image: !!result.image, mean: result.data.samples[0].meanLuma };
  });
  expect(second.image).toBe(false);
  expect(second.mean).toBeGreaterThan(30);
  expect(receivedImages).toBe(0);
  expect((await readState(page)).tracks).toEqual(before.tracks);
});
