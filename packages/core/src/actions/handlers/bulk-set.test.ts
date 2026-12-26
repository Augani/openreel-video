import { describe, it, expect } from "vitest";
import { ActionExecutor } from "../action-executor";
import type { Project } from "../../types/project";
import type { Action } from "../../types/actions";

function makeProject(): Project {
  const clip = {
    id: "c1",
    mediaId: "m1",
    trackId: "t1",
    startTime: 0,
    duration: 5,
    inPoint: 0,
    outPoint: 5,
    effects: [
      { id: "e1", type: "blur", params: {}, enabled: true },
      { id: "e2", type: "vignette", params: {}, enabled: true },
    ],
    audioEffects: [],
    transform: {
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      anchor: { x: 0.5, y: 0.5 },
      rotation: 0,
      opacity: 1,
    },
    volume: 1,
    keyframes: [
      { id: "k1", time: 0, property: "opacity", value: 1, easing: "linear" },
    ],
  };
  return {
    id: "p1",
    name: "Test",
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2 },
    timeline: {
      duration: 5,
      markers: [],
      subtitles: [
        { id: "s1", text: "hello", startTime: 0, endTime: 2 },
      ],
      tracks: [
        {
          id: "t1",
          type: "video",
          name: "V1",
          clips: [clip],
          transitions: [],
          locked: false,
          hidden: false,
          muted: false,
          solo: false,
        },
      ],
    },
    mediaLibrary: { items: [] },
  } as unknown as Project;
}

const act = (type: string, params: Record<string, unknown>): Action => ({
  type,
  id: `a-${type}`,
  timestamp: Date.now(),
  params,
});

const clip = (p: Project) => p.timeline.tracks[0].clips[0];

describe("bulk-set handlers", () => {
  it("effect/setOrder reorders effects and undoes", async () => {
    const executor = new ActionExecutor();
    const project = makeProject();
    await executor.execute(act("effect/setOrder", { clipId: "c1", effectIds: ["e2", "e1"] }), project);
    expect(clip(project).effects.map((e) => e.id)).toEqual(["e2", "e1"]);
    await executor.undo(project);
    expect(clip(project).effects.map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  it("effect/setOrder rejects an invalid permutation", async () => {
    const executor = new ActionExecutor();
    const project = makeProject();
    const res = await executor.execute(act("effect/setOrder", { clipId: "c1", effectIds: ["e1"] }), project);
    expect(res.success).toBe(false);
  });

  it.each([
    ["keyframe/setAll", { keyframes: [] }],
    ["speed/setKeyframes", { keyframes: [] }],
    ["clip/setReverse", { reversed: true }],
  ] as const)("%s respects the lock on the containing track before recording history", async (type, change) => {
    const executor = new ActionExecutor();
    const project = makeProject();
    Object.assign(project.timeline.tracks[0], { locked: true });
    const before = structuredClone(clip(project));
    const result = await executor.execute(act(type, { clipId: "c1", ...change }), project);
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/locked/i);
    expect(clip(project)).toEqual(before);
    expect(executor.getHistory().getUndoStackSize()).toBe(0);
  });

  it("keyframe/setAll replaces keyframes and undoes", async () => {
    const executor = new ActionExecutor();
    const project = makeProject();
    const next = [
      { id: "k2", time: 1, property: "opacity", value: 0.5, easing: "linear" },
      { id: "k3", time: 2, property: "opacity", value: 0, easing: "linear" },
    ];
    await executor.execute(act("keyframe/setAll", { clipId: "c1", keyframes: next }), project);
    expect(clip(project).keyframes).toHaveLength(2);
    await executor.undo(project);
    expect(clip(project).keyframes).toHaveLength(1);
  });

  it("subtitle/replace updates a subtitle and undoes", async () => {
    const executor = new ActionExecutor();
    const project = makeProject();
    await executor.execute(
      act("subtitle/replace", { subtitleId: "s1", subtitle: { id: "s1", text: "world", startTime: 0, endTime: 3 } }),
      project,
    );
    expect(project.timeline.subtitles[0].text).toBe("world");
    expect(project.timeline.subtitles[0].endTime).toBe(3);
    await executor.undo(project);
    expect(project.timeline.subtitles[0].text).toBe("hello");
  });
});
