import { expect, test } from "@playwright/test";
import type { Project, Transition } from "@openreel/core";
import { openEditor } from "./helpers";
import { awaitPaint, installProbes, seedClips } from "./timeline-perf-lib";

interface TestWindow {
  __openreelE2E: {
    project: { getState(): { project: Project }; setState(value: { project: Project }): void };
    renderCache: { getStatus(): { segments: unknown[] } };
  };
}

// Repeat on each production build to compare timings. Only correctness gates CI.
test("the render bar and agent status agree on a long timeline with crossfades", async ({ page }) => {
  await openEditor(page);
  const ids = await seedClips(page, 800, false);
  const transitions: Transition[] = [];
  for (let i = 2; i < ids.length; i += 5) {
    transitions.push({
      id: `fade-${i}`, type: "crossfade", clipAId: ids[i - 1], clipBId: ids[i],
      duration: 0.25, params: {},
    });
  }

  await installProbes(page);
  const start = await page.evaluate(({ transitions, duration }) => {
    const store = (window as unknown as TestWindow).__openreelE2E.project;
    const { project } = store.getState();
    const tracks = project.timeline.tracks.map((track) =>
      track.name === "Main" ? { ...track, transitions } : track,
    );
    const now = performance.now();
    store.setState({ project: { ...project, timeline: { ...project.timeline, tracks, duration } } });
    return now;
  }, { transitions, duration: ids.length });
  const paint = await awaitPaint(
    page,
    `() => document.querySelector('[data-testid="render-status-segment"][data-start="1.750"]')`,
    start,
  );
  const bar = page.getByRole("img", { name: "Render status" });
  await expect(bar).toBeVisible();
  const rendered = await bar.getByTestId("render-status-segment").evaluateAll((nodes) =>
    nodes.map((node) => ({
      start: Number(node.getAttribute("data-start")),
      end: Number(node.getAttribute("data-end")),
      level: node.getAttribute("data-level"),
    })),
  );
  const { ms, segments } = await page.evaluate(() => {
    const { renderCache } = (window as unknown as TestWindow).__openreelE2E;
    const start = performance.now();
    const { segments } = renderCache.getStatus();
    return { ms: performance.now() - start, segments };
  });
  const expected = transitions.map((_, i) => ({ start: 5 * i + 1.75, end: 5 * i + 2.25, level: "light" }));
  expect(segments).toEqual(expected.map((range) => ({ ...range, reasons: ["transition"] })));
  // The timeline may window the visible portion of the bar. The agent sees the full sequence.
  expect(rendered.length).toBeGreaterThan(0);
  expect(rendered).toEqual(expected.slice(0, rendered.length));
  console.log("[render-status]", JSON.stringify({
    paintMs: paint.ms, longTasks: paint.longTasks, statusMs: ms, bars: rendered.length,
  }));
});
