import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Project } from "@openreel/core";
import { importInput } from "./helpers";

interface EditorTestWindow {
  __openreelE2E: {
    project: { getState(): { project: Project } };
  };
}

test("dragging a video thumbnail adds the source video to the timeline", async ({ page }, testInfo) => {
  const source = testInfo.outputPath("drag-video.mp4");
  mkdirSync(dirname(source), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4",
    "-c:v", "libx264", source,
  ]);

  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Horizontal/ }).click();
  await importInput(page).setInputFiles(source);
  const card = page.getByLabel("Select media drag-video.mp4");
  const thumbnail = card.locator("img");
  await expect(thumbnail).toBeVisible();
  // The media card owns the drag. A natively draggable image can add its own
  // browser-generated image payload to the transfer.
  await expect(card).toHaveAttribute("draggable", "true");
  await expect(thumbnail).toHaveAttribute("draggable", "false");

  const readMedia = () => page.evaluate(() => {
    const { project } = (window as unknown as EditorTestWindow).__openreelE2E.project.getState();
    return {
      sources: project.mediaLibrary.items.map(({ id, type }) => ({ id, type })),
      clipSources: project.timeline.tracks
        .filter((track) => track.type === "video")
        .flatMap((track) => track.clips.map((clip) => clip.mediaId)),
    };
  });
  const before = await readMedia();
  expect(before.sources).toEqual([{ id: expect.any(String), type: "video" }]);
  expect(before.clipSources).toEqual([]);

  await thumbnail.dragTo(page.locator(".workspace-timeline-lanes"));

  await expect.poll(readMedia).toEqual({
    sources: before.sources,
    clipSources: [before.sources[0].id],
  });
});
