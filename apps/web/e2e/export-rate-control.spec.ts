import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { openEditor } from "./helpers";
import { E2E_FFMPEG, E2E_FFPROBE } from "./env";
import type { useProjectStore } from "../src/stores/project-store";

type RateWindow = Window & {
  __openreelE2E: { project: typeof useProjectStore };
  exportConfigs: { codec: string; bitrate?: number; mode?: string }[];
};

for (const [choice, mode] of [["cbr", "constant"], ["vbr", "variable"]] as const) {
  test(`custom ${choice.toUpperCase()} reaches the real video encoder and produces a playable download`, async ({ page }, info) => {
    test.setTimeout(150_000);
    await page.addInitScript(() => {
      const seen: RateWindow["exportConfigs"] = [];
      (window as unknown as RateWindow).exportConfigs = seen;
      const configure = VideoEncoder.prototype.configure;
      VideoEncoder.prototype.configure = function (config) {
        configure.call(this, config);
        if (config.width === 640 && config.height === 360 && config.bitrate === 2_000_000) {
          seen.push({ codec: config.codec, bitrate: config.bitrate, mode: config.bitrateMode });
        }
      };
    });
    await openEditor(page);
    await page.evaluate(async () => {
      const { project } = (window as unknown as RateWindow).__openreelE2E;
      await project.getState().updateSettings({ width: 640, height: 360, frameRate: 24 });
    });
    await page.getByRole("button", { name: "Export", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("tab", { name: "Custom Settings" }).click();
    const picker = dialog.getByTestId("export-rate-control-mode");
    await picker.selectOption("cbr");
    if (choice === "vbr") await picker.selectOption(choice);
    await expect(picker).toHaveValue(choice);
    await dialog.getByLabel("Bitrate (kbps)", { exact: true }).fill("2000");
    const start = dialog.getByRole("button", { name: "Export Video", exact: true }).last();
    await expect(start).toBeEnabled();
    const download = page.waitForEvent("download", { timeout: 105_000 });
    await start.click();
    const file = info.outputPath(choice + ".mp4");
    await (await download).saveAs(file);

    const configs = await page.evaluate(() => (window as unknown as RateWindow).exportConfigs);
    expect(configs).toContainEqual({ codec: expect.stringMatching(/^avc/), bitrate: 2_000_000, mode });
    const stream = JSON.parse(execFileSync(E2E_FFPROBE, [
      "-v", "error", "-select_streams", "v:0", "-show_entries",
      "stream=width,height,codec_name,nb_frames,bit_rate,duration", "-of", "json", file,
    ], { encoding: "utf8" })).streams[0];
    expect(stream).toMatchObject({ codec_name: "h264", width: 640, height: 360 });
    expect(Number(stream.nb_frames)).toBeGreaterThan(20);
    execFileSync(E2E_FFMPEG, ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);
    await info.attach("encoder-settings", { body: JSON.stringify({ configs, stream }), contentType: "application/json" });
  });
}
