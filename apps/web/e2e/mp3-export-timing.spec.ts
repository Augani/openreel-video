import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { importInput, openEditor, settle } from "./helpers";
import { E2E_FFMPEG } from "./env";

const SAMPLE_RATE = 48000;
// Short songs are decoded whole by the browser. Only longer ones are streamed through mediabunny.
const STREAMED_SECONDS = 60;
const AUDIBLE = 0.2;
const TOLERANCE_MS = 5;

interface Hook {
  project: { getState(): Record<string, any> };
  exportQueue: { getState(): Record<string, any> };
}

const firstSoundMs = (path: string) => {
  const pcm = execFileSync(E2E_FFMPEG, ["-v", "error", "-i", path, "-ac", "1", "-ar", `${SAMPLE_RATE}`, "-f", "f32le", "-"], { maxBuffer: 1e8 });
  const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  const first = samples.findIndex((sample) => Math.abs(sample) > AUDIBLE);
  // A missing signal returns -1, which otherwise looks within 5 ms of the start.
  expect(first, `Expected an audible sample in ${path}`).toBeGreaterThanOrEqual(0);
  return (first / SAMPLE_RATE) * 1000;
};

// Below 32 kHz the encoder delay is longer than a whole MP3 frame.
const SONGS = [{ sampleRate: 44100, beepAt: 0.5 }, { sampleRate: 24000, beepAt: 0 }];

for (const { sampleRate, beepAt } of SONGS) {
  test(`a long ${sampleRate} Hz MP3 is heard in the exported video when it is heard in the file`, async ({ page }, testInfo) => {
    const song = testInfo.outputPath("beep.mp3");
    const beep = `aevalsrc='if(between(t,${beepAt},${beepAt + 0.1}),0.8*sin(2*PI*1000*t),0)':s=${sampleRate}:d=${STREAMED_SECONDS}`;
    execFileSync(E2E_FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", beep, "-ac", "2", "-c:a", "libmp3lame", "-b:a", "192k", song]);

    await openEditor(page);
    await importInput(page).setInputFiles(song);
    await page.getByLabel("Select media beep.mp3").waitFor({ timeout: 30_000 });
    const id = await page.evaluate(async () => {
      const { project, exportQueue } = (window as unknown as { __openreelE2E: Hook }).__openreelE2E;
      const { mediaLibrary, timeline } = project.getState().project;
      const item = mediaLibrary.items.find((media: { name: string }) => media.name === "beep.mp3");
      const lane = timeline.tracks.find((track: { type: string; clips: unknown[] }) => track.type === "audio" && !track.clips.length);
      for (const track of timeline.tracks) if (track.id !== lane.id && track.type !== "text") await project.getState().muteTrack(track.id, true);
      const added = await project.getState().addClip(lane.id, item.id, 0);
      if (!added.success) throw new Error(added.error?.message);
      const settings = { width: 640, height: 360, frameRate: 30, format: "mp4", codec: "h264", bitrate: 2000, range: { startTime: 0, endTime: 2 } };
      const job = exportQueue.getState().enqueue({ settings, presetLabel: "MP3 timing" });
      exportQueue.getState().start();
      return job.id as string;
    });
    await settle(page);
    const job = () =>
      page.evaluate(
        (jobId) => (window as unknown as { __openreelE2E: Hook }).__openreelE2E.exportQueue.getState().queue.jobs.find((entry: { id: string }) => entry.id === jobId),
        id,
      );
    await expect.poll(async () => (await job()).status, { timeout: 60_000 }).toBe("completed");

    await page.getByRole("button", { name: "Export queue", exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("export-queue-panel").getByRole("button", { name: `Download ${(await job()).outputName}` }).click(),
    ]);
    const video = testInfo.outputPath("video.mp4");
    await download.saveAs(video);

    const late = firstSoundMs(video) - firstSoundMs(song);
    expect(Math.abs(late)).toBeLessThan(TOLERANCE_MS);
  });
}
