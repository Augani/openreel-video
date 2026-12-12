import { describe, expect, it, vi } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { makeProjectWithClip } from "./test-fixtures";
import { getAnimatedVideoEffects } from "@openreel/core/video/animated-video-effects";
import { ActionExecutor } from "@openreel/core/actions/action-executor";
import { ActionHistory } from "@openreel/core/actions/action-history";
import type { MediaItem } from "@openreel/core/types/project";

const look = {
  name: "Daybreak", clipId: "c1",
  steps: [
    { type: "brightness", params: { value: 0.1 }, animation: [
      { param: "value", at: 0, value: 0 }, { param: "value", at: 1, value: 0.4 },
    ] },
    { type: "vignette", params: { amount: 0.35 } },
  ],
};

describe("visual editing tools", () => {
  it("saves an animated stack, samples in runtime units and undoes both the clip and preset together", async () => {
    const history = new ActionHistory();
    const host = new HeadlessHost(makeProjectWithClip(), { history });
    const result = await executeTool("create_custom_effect", look, host);
    expect(result.ok, result.summary).toBe(true);
    const project = host.getProject();
    const clip = project.timeline.tracks[0]!.clips[0]!;
    expect(clip.effects[1]?.params.amount).toBe(35);
    expect(getAnimatedVideoEffects(clip, 2.5)[0]?.params.value).toBe(20);
    expect(project.effectPresets?.[0]?.keyframes.map(k => k.time)).toEqual([0, 1]);
    expect((await new ActionExecutor(history).undo(project)).success).toBe(true);
    expect(project.effectPresets).toBeUndefined();
    expect(project.timeline.tracks[0]!.clips[0]!.effects).toEqual([]);
  });

  it.each([
    { type: "blur", params: { radius: -4 } },
    { type: "brightness", params: { value: Infinity } },
    { type: "grain", animation: [{ param: "colored", value: 1, at: 0 }] },
    { type: "hue", params: { code: "bad" } },
    { type: "shader" },
  ])("rejects the whole stack for invalid steps %j", async step => {
    const host = new HeadlessHost(makeProjectWithClip());
    const invalid = await executeTool("create_custom_effect", { ...look, steps: [...look.steps, step] }, host);
    expect(invalid.ok).toBe(false);
    expect(host.getProject()).toEqual(makeProjectWithClip());
  });

  it("never changes locked targets", async () => {
    const project = makeProjectWithClip();
    project.timeline.tracks[0] = { ...project.timeline.tracks[0]!, locked: true };
    const host = new HeadlessHost(project);
    expect((await executeTool("create_custom_effect", look, host)).ok).toBe(false);
    expect(project.effectPresets).toBeUndefined();
  });

  it("adds an independent muted inset without shifting footage and refuses a range past source out", async () => {
    const project = makeProjectWithClip();
    project.mediaLibrary.items.push({ id: "m1", type: "video", metadata: { duration: 5 } } as MediaItem);
    const host = new HeadlessHost(project);
    const request = { mediaId: "m1", startTime: 4, duration: 2, sourceIn: 1, position: "top-left" };
    expect((await executeTool("add_media_overlay", { ...request, duration: 6 }, host)).ok).toBe(false);
    expect(project.timeline.tracks.length).toBe(1);
    const result = await executeTool("add_media_overlay", request, host);
    expect(result.ok, result.summary).toBe(true);
    const inset = project.timeline.tracks[0]!.clips[0]!;
    expect(inset).toMatchObject({ startTime: 4, volume: 0, inPoint: 1, outPoint: 3 });
    expect(inset.transform.position.x).toBeLessThan(0);
    expect(inset.transform.position.y).toBeLessThan(0);
    expect(project.timeline.tracks[1]?.clips[0]?.startTime).toBe(0);
    expect(project.timeline.duration).toBe(6);
  });

  it("bounds render work before calling the host", async () => {
    const inspectFrames = vi.fn(async () => ({ ok: true, summary: "frames" }));
    const host = Object.assign(new HeadlessHost(makeProjectWithClip()), { inspectFrames });
    for (const args of [{ times: [] }, { times: [-1] }, { times: [NaN] }, { times: [1], frames: [1] },
      { frames: [0.1] }, { frames: Array(10).fill(0) }, { maxSize: 9999 }, { times: [0,1,2,3,4], compareEffects: true }]) {
      expect((await executeTool("inspect_frames", args, host)).ok).toBe(false);
    }
    expect(inspectFrames).not.toHaveBeenCalled();
    expect((await executeTool("inspect_frames", { frames: [0, 1, 29] }, host)).ok).toBe(true);
    expect(inspectFrames).toHaveBeenCalledOnce();
  });
});

describe("structural timeline review", () => {
  it("reports gaps, short cuts and conflicting captions but respects picture covering a gap", async () => {
    const project = makeProjectWithClip();
    project.mediaLibrary.items.push({ id: "m1", type: "video", metadata: { duration: 5 } } as MediaItem);
    const track = project.timeline.tracks[0]!;
    const clip = track.clips[0]!;
    track.clips.push({ ...clip, id: "flash", startTime: 6, duration: 2/30 });
    project.timeline.subtitles.push(
      { id: "one", startTime: 0, endTime: 2, text: "First" },
      { id: "two", startTime: 1, endTime: 3, text: "Second" },
    );
    const host = new HeadlessHost(project);
    const review = () => executeTool("review_timeline", {}, host);
    expect((await review()).data).toMatchObject({ total: 3, findings: [
      { reason: "overlapping-captions", ids: ["one", "two"] },
      { reason: "picture-gap", inspectAt: 5.5 }, { reason: "short-clip", ids: ["flash"] },
    ] });
    project.timeline.tracks.push({ ...track, id: "cover", clips: [{ ...clip, id: "cutaway", trackId: "cover", startTime: 5, duration: 1 }] });
    expect((await review()).data).toMatchObject({ total: 2 });
    project.timeline.tracks[1] = { ...project.timeline.tracks[1]!, hidden: true };
    expect((await review()).data).toMatchObject({ total: 3 });
  });
});
