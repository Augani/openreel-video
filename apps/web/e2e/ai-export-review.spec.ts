import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { openEditor } from "./helpers";
import { E2E_FFMPEG, E2E_FFPROBE } from "./env";
import type { useAIConnectionStore } from "../src/stores/ai-connection-store";
import type { useChatStore } from "../src/stores/chat-store";

type TestWindow = Window & {
  __openreelE2E: { chat: typeof useChatStore; aiConnection: typeof useAIConnectionStore };
  encodedTargets: number[];
};

test("the agent prepares a local export and only the user's revised settings reach the encoder", async ({ page }, info) => {
  await page.addInitScript(() => {
    const targets: number[] = [];
    (window as unknown as TestWindow).encodedTargets = targets;
    const configure = VideoEncoder.prototype.configure;
    VideoEncoder.prototype.configure = function (config) {
      configure.call(this, config);
      if (config.width === 640 && config.height === 360 && config.bitrateMode === "constant") targets.push(config.bitrate!);
    };
  });
  await openEditor(page);
  let downloads = 0;
  page.on("download", () => { downloads++; });
  const calls = [
    { name: "get_export_options", args: {} },
    { name: "open_export", args: { format: "mp4", width: 640, height: 360, frameRate: 24, bitrateMode: "cbr", bitrateKbps: 2700 } },
  ];
  let index = 0;
  const replies: unknown[] = [];
  await page.route("https://fixture.invalid/v1/chat/completions", async (route) => {
    const { messages } = route.request().postDataJSON();
    if (index > 0) replies.push(JSON.parse(messages.at(-1).content));
    const call = calls[index++];
    const message = call ? { role: "assistant", content: null, tool_calls: [{
      id: "step-" + index, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) },
    }] } : { role: "assistant", content: "Review your MP4 settings in Export." };
    await route.fulfill({ json: { choices: [{ message, finish_reason: call ? "tool_calls" : "stop" }] } });
  });
  await page.evaluate(async () => {
    const { aiConnection, chat } = (window as unknown as TestWindow).__openreelE2E;
    aiConnection.getState().configure({ provider: "compatible", model: "fixture", baseUrl: "https://fixture.invalid/v1" });
    await chat.getState().send("Prepare a 640x360 MP4 at 24 fps and 2700 kbps CBR for my review.");
  });
  expect(replies).toMatchObject([
    { data: { platform: "web" } },
    { data: { codec: "h264", format: "mp4", bitrateMode: "cbr", bitrateKbps: 2700 } },
  ]);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(dialog.getByRole("tab", { name: "Custom Settings" })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByTestId("export-rate-control-mode")).toHaveValue("cbr");
  const input = dialog.getByLabel("Bitrate (kbps)", { exact: true });
  await expect(input).toHaveValue("2700");
  const encodedTargets = () => page.evaluate(() => (window as unknown as TestWindow).encodedTargets);
  expect(await encodedTargets()).toEqual([]);
  expect(downloads).toBe(0);
  await input.fill("2300");
  const download = page.waitForEvent("download", { timeout: 105_000 });
  await dialog.getByRole("button", { name: "Export Video", exact: true }).last().click();
  const file = info.outputPath("review.mp4");
  await (await download).saveAs(file);
  expect(downloads).toBe(1);
  const targets = await encodedTargets();
  expect(targets).toContain(2_300_000);
  expect(targets).not.toContain(2_700_000);
  const stream = JSON.parse(execFileSync(E2E_FFPROBE, [
    "-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=width,height,codec_name,r_frame_rate,nb_frames,duration", "-of", "json", file,
  ], { encoding: "utf8" })).streams[0];
  expect(stream).toMatchObject({ codec_name: "h264", width: 640, height: 360, r_frame_rate: "24/1" });
  expect(Number(stream.nb_frames)).toBeGreaterThan(20);
  execFileSync(E2E_FFMPEG, ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);
  await info.attach("export-review", { body: JSON.stringify({ stream, targets, downloads }), contentType: "application/json" });
});
