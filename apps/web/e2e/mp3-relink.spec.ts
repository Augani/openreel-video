import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import type { useProjectStore } from "../src/stores/project-store";
import { E2E_FFMPEG, E2E_FFPROBE } from "./env";
import { AUDIO_FIXTURE_PATH } from "./global-setup";
import { importInput, openEditor } from "./helpers";

for (const rate of [44100, 24000]) {
  test(`a full-length ${rate} Hz MP3 from an older project can still be split after relinking`, async ({ page }, testInfo) => {
    const path = testInfo.outputPath("relink.mp3");
    execFileSync(E2E_FFMPEG, [
      "-v", "error", "-y", "-i", AUDIO_FIXTURE_PATH, "-ar", String(rate), "-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", path,
    ]);
    // Older projects counted every decoded packet, including encoder and decoder delay.
    const packets = Number(execFileSync(E2E_FFPROBE, [
      "-v", "error", "-count_packets", "-select_streams", "a:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path,
    ], { encoding: "utf8" }).trim());
    expect(packets).toBeGreaterThan(0);
    const oldDuration = packets * (rate >= 32000 ? 1152 : 576) / rate;

    await openEditor(page);
    await importInput(page).setInputFiles(path);
    await page.getByLabel("Select media relink.mp3").waitFor({ timeout: 30_000 });
    const result = await page.evaluate(async duration => {
      const store = (window as unknown as { __openreelE2E: { project: typeof useProjectStore } }).__openreelE2E.project;
      const { project } = store.getState();
      const source = project.mediaLibrary.items.find(item => item.name === "relink.mp3")!;
      const track = project.timeline.tracks.find(t => t.type === "audio" && !t.clips.length)!;
      const file = new File([source.blob!], source.name, { type: "audio/mpeg" });
      const clips = () => store.getState().project.timeline.tracks.find(t => t.id === track.id)!.clips;
      const saved = { ...source, metadata: { ...source.metadata, duration } };
      const items = project.mediaLibrary.items.map(item => item.id === saved.id ? saved : item);
      store.setState({ project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } });
      const added = await store.getState().addClip(track.id, saved.id, 0);
      if (!added.success) throw new Error(added.error?.message);
      const original = clips()[0];
      const replacement = await store.getState().replaceMediaAsset(saved.id, file);
      if (!replacement.success) throw new Error(replacement.error?.message);
      const relinked = store.getState().project.mediaLibrary.items.find(item => item.id === saved.id)!;
      const relinkedClip = clips()[0];
      const split = await store.getState().splitClip(original.id, 1);
      if (!split.success) throw new Error(split.error?.message);
      const windows = clips().map(clip => [clip.inPoint, clip.outPoint]);
      await store.getState().undo();
      return {
        duration: relinked.metadata.duration, windows,
        beforeSplit: [relinkedClip.id === original.id, relinkedClip.startTime, relinkedClip.duration, relinkedClip.inPoint, relinkedClip.outPoint],
        undone: clips().map(clip => [clip.id === original.id, clip.startTime, clip.inPoint, clip.outPoint]),
      };
    }, oldDuration);
    expect(result.duration).toBeCloseTo(oldDuration, 8);
    expect(result.beforeSplit).toEqual([true, 0, oldDuration, 0, oldDuration]);
    expect(result.windows).toEqual([[0, 1], [1, oldDuration]]);
    expect(result.undone).toEqual([[true, 0, 0, oldDuration]]);
  });
}
