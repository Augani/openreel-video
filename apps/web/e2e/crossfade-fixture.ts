import type { Page } from "@playwright/test";
import type { ProjectState } from "../src/stores/project-store";
import { clipsOf, readState } from "./helpers";

/** With the standard editor fixture, cut red to SMPTE bars at 3.5s, leaving handles on both sides. */
export async function addFixtureCrossfade(page: Page) {
  const [main] = clipsOf(await readState(page), "Main");
  return page.evaluate(async id => {
    const api = (window as unknown as { __openreelE2E: { project: { getState(): ProjectState } } }).__openreelE2E;
    const state = () => api.project.getState();
    const { trackId, mediaId } = state().getClip(id)!;
    if (!(await state().splitClip(id, 4.5)).success) throw new Error("Split failed");
    const [a, b] = state().project.timeline.tracks.find(t => t.id === trackId)!
      .clips.slice().sort((a, b) => a.startTime - b.startTime);
    if (!(await state().trimClip(a.id, undefined, 3.5)).success) throw new Error("Trim failed");
    if (!(await state().moveClip(b.id, 3.5)).success) throw new Error("Move failed");
    const transition = await state().addClipTransition({
      id: "main-dissolve", clipAId: a.id, clipBId: b.id, type: "crossfade", duration: 1, params: {},
    });
    if (!transition) throw new Error("Transition failed");
    return { trackId, mediaId, clipAId: a.id, clipBId: b.id, id: transition.id };
  }, main.id);
}
