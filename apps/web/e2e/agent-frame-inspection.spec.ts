import { expect, test } from "@playwright/test";
import type { useAIConnectionStore } from "../src/stores/ai-connection-store";
import type { useChatStore } from "../src/stores/chat-store";
import { addFixtureCrossfade } from "./crossfade-fixture";
import { openEditor, readState, seek } from "./helpers";

interface AgentWindow {
  __openreelE2E: { aiConnection: typeof useAIConnectionStore; chat: typeof useChatStore };
}

interface Sample {
  time: number;
  frame: number;
  sampleTimeSec: number;
  clipIds?: string[];
  transitions?: { progress: number }[];
  meanRgbChange?: number;
  meanLuma: number;
}

test("a connected model sees the sampled sequence frame and both sides of a dissolve", async ({ page }) => {
  await openEditor(page);
  const { mediaId, clipAId, clipBId, id, trackId } = await addFixtureCrossfade(page);
  await seek(page, 1.25);
  const before = await readState(page);
  const times = [2.73, 3.49, 3.5, 3.532, 3.72, 4.3];
  const calls = [
    { times, maxSize: 256 },
    { frames: [104, 105], compareEffects: true, includeImage: false },
    { times: [3.532], mediaId, includeImage: false },
  ];
  let index = 0;
  const results: Sample[][] = [];
  let images = 0;
  await page.route("https://fixture.invalid/v1/chat/completions", async route => {
    // Check the serialized provider requests, including text-only results.
    const { messages } = route.request().postDataJSON() as {
      messages: { role: string; content: string | { image_url?: { url: string } }[] }[];
    };
    const content = messages.filter(m => m.role === "tool").at(-1)?.content;
    if (typeof content === "string") results.push(JSON.parse(content).data?.samples ?? []);
    images = messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
      .filter(part => part.image_url?.url.startsWith("data:image/jpeg;base64,")).length;
    const args = calls[index++];
    const message = args ? { role: "assistant", content: null, tool_calls: [{
      id: "inspect-" + index, type: "function", function: { name: "inspect_frames", arguments: JSON.stringify(args) },
    }] } : { role: "assistant", content: "Reviewed." };
    await route.fulfill({ json: { choices: [{ message, finish_reason: args ? "tool_calls" : "stop" }] } });
  });

  const errors = await page.evaluate(async () => {
    const { aiConnection, chat } = (window as unknown as AgentWindow).__openreelE2E;
    aiConnection.getState().configure({ provider: "compatible", model: "fixture", baseUrl: "https://fixture.invalid/v1" });
    await chat.getState().send("Inspect the crossfade and the original material.");
    const state = chat.getState();
    return [state.error, ...state.messages.at(-1)!.toolCalls.map(c => c.result?.error)].filter(Boolean);
  });
  expect(errors).toEqual([]);
  expect(images).toBe(1);
  expect(results).toHaveLength(3);
  const [timeline, pairs, source] = results;
  expect(timeline.map(s => s.time)).toEqual(times);
  expect(timeline[0].clipIds).toEqual([clipAId]);
  expect(timeline[5].clipIds).toEqual([clipBId]);
  for (const s of timeline.slice(1, 5)) {
    expect(s.clipIds?.slice().sort()).toEqual([clipAId, clipBId].sort());
    expect(s.transitions).toMatchObject([{ id, trackId, type: "crossfade", clipAId, clipBId }]);
    expect(s.sampleTimeSec).toBe(s.frame / 30);
    expect(s.transitions![0].progress).toBeCloseTo(s.sampleTimeSec - 3, 6);
  }
  expect(timeline[0].transitions).toEqual([]);
  expect(timeline[5].transitions).toEqual([]);
  expect(timeline[2].frame).toBe(105);
  expect(timeline[3]).toMatchObject({ frame: 105, sampleTimeSec: 3.5, meanRgbChange: 0, meanLuma: timeline[2].meanLuma });
  expect(timeline[4].meanRgbChange).toBeGreaterThan(0);
  expect(pairs.map(s => s.frame)).toEqual([104, 104, 105, 105]);
  for (const [i, sample] of pairs.entries()) {
    expect(sample.transitions).toEqual(timeline[1 + Math.floor(i / 2)].transitions);
  }
  expect(source).toMatchObject([{ time: 3.532, sampleTimeSec: 3.532, mode: "source" }]);
  expect(source[0]).not.toHaveProperty("clipIds");
  expect(source[0]).not.toHaveProperty("transitions");
  const after = await readState(page);
  expect(after.playhead).toBe(before.playhead);
  expect(after.tracks).toEqual(before.tracks);
});
