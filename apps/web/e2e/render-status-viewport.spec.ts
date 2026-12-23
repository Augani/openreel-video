import { expect, test } from "@playwright/test";
import type { Project } from "@openreel/core";
import { openEditor, setZoom } from "./helpers";
import { awaitPaint, frameRun, installProbes, seedClips } from "./timeline-perf-lib";

interface EditorWindow {
  __openreelE2E: {
    project: { getState(): { project: Project }; setState(value: { project: Project }): void };
    renderCache: { getStatus(): { segments: { start: number; end: number; level: string }[] } };
  };
}

// Set PERF_STATUS_CLIPS=6000 on both production builds to measure long timeline zoom and scroll.
test("render status follows distant cuts while agent queries cover the entire sequence", async ({ page }) => {
  const count = Number(process.env.PERF_STATUS_CLIPS || 600);
  await openEditor(page);
  await seedClips(page, count, false);
  await installProbes(page);
  const start = await page.evaluate((duration) => {
    const store = (window as unknown as EditorWindow).__openreelE2E.project;
    const { project } = store.getState();
    const tracks = project.timeline.tracks.map((track) => track.name !== "Main" ? track : {
      ...track,
      // Different estimates keep adjacent light segments separate.
      clips: track.clips.map((clip, i) => ({
        ...clip,
        effects: [{ id: `fx-${i}`, type: i % 2 ? "brightness" : "grain", enabled: true, params: {} }],
      })),
    });
    const now = performance.now();
    store.setState({ project: { ...project, timeline: { ...project.timeline, tracks, duration } } });
    return now;
  }, count);
  const paint = await awaitPaint(page, `() => document.querySelector('[data-testid="render-status-segment"]')`, start);
  const bar = page.getByRole("img", { name: "Render status" });
  const bars = bar.getByTestId("render-status-segment");
  const mounted = await bars.count();
  if (process.env.PERF_STATUS_CLIPS) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const taskMs = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      return metrics.find((m) => m.name === "TaskDuration")!.value * 1000;
    };
    const t0 = await taskMs();
    const zoom = await frameRun(page,
      `i => window.__openreelE2E.timeline.getState().setZoom([80, 120, 160, 100][i % 4])`, 32);
    const t1 = await taskMs();
    const scroll = await frameRun(page,
      `i => { document.querySelector('[data-testid="timeline-tracks-scroll"]').scrollLeft = (i + 1) * 80; }`, 96);
    const t2 = await taskMs();
    await cdp.detach();
    console.log("[status-window]", JSON.stringify({
      count, mounted, paint: paint.ms, zoomMs: t1 - t0, scrollMs: t2 - t1, zoom, scroll,
    }));
  } else {
    // The timing mode also runs against older builds that mount every segment.
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(count);
  }

  const tracks = page.getByTestId("timeline-tracks-scroll");
  for (const [time, zoom] of [[Math.floor(count / 2), 100], [count - 1, 160], [0, 50]]) {
    await setZoom(page, zoom);
    await tracks.evaluate((el, x) => { el.scrollLeft = x; }, time * zoom);
    const segment = bar.locator(`[data-start="${time.toFixed(3)}"]`);
    await expect(segment).toBeInViewport();
    await expect(segment).toHaveAttribute("data-end", (time + 1).toFixed(3));
    await expect(segment).toHaveAttribute("data-level", "light");
    await expect(segment).toHaveCSS("width", `${zoom}px`);
    if (!process.env.PERF_STATUS_CLIPS) {
      const distant = time === 0 ? count - 1 : 0;
      await expect(bar.locator(`[data-start="${distant.toFixed(3)}"]`)).toHaveCount(0);
    }
  }
  const status = await page.evaluate(() =>
    (window as unknown as EditorWindow).__openreelE2E.renderCache.getStatus().segments,
  );
  expect(status).toHaveLength(count);
  expect(status.every((range, i) => range.start === i && range.end === i + 1 && range.level === "light")).toBe(true);
});
