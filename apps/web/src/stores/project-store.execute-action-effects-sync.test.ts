import "../test/install-local-storage-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Project } from "@openreel/core";
import { useProjectStore } from "./project-store";
import { createEmptyProject } from "./project/project-helpers";

const bridge = vi.hoisted(() => ({ deserialize: vi.fn() }));
vi.mock("../bridges/effects-bridge", async original => ({
  ...await original<typeof import("../bridges/effects-bridge")>(),
  getEffectsBridge: () => ({
    isInitialized: () => true,
    deserializeEffects: bridge.deserialize,
    clearEffects: vi.fn(),
  }),
}));

function projectWithClip(): Project {
  const project = createEmptyProject("Agent edit");
  const clip: Clip = {
    id: "clip-1", mediaId: "source", trackId: "main", startTime: 0,
    duration: 5, inPoint: 0, outPoint: 5, volume: 1, keyframes: [], audioEffects: [],
    transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 },
      anchor: { x: .5, y: .5 }, rotation: 0, opacity: 1 },
    effects: [],
  };
  return { ...project, timeline: { ...project.timeline, duration: 5, tracks: [{
    id: "main", name: "Main", type: "video", clips: [clip], locked: false,
    hidden: false, muted: false, solo: false, transitions: [],
  }] } };
}

const lastSync = () => bridge.deserialize.mock.calls.filter(([id]) => id === "clip-1").at(-1)?.[1];
const action = (type: string, params: Record<string, unknown>) =>
  ({ type, id: crypto.randomUUID(), timestamp: Date.now(), params });

beforeEach(() => {
  useProjectStore.getState().loadProject(projectWithClip());
  vi.clearAllMocks();
});

// Agent tools and the MCP server dispatch plain actions through executeAction
// rather than the store's addVideoEffect / updateColorGrading helpers.
describe("executeAction keeps the effects bridge in step with the project", () => {
  it("pushes an effect added by a plain action to the preview pipeline", async () => {
    const result = await useProjectStore.getState().executeAction(action("effect/add", {
      clipId: "clip-1", effectType: "saturation", params: { value: 0 }, effectId: "fx-1",
    }));
    expect(result.success).toBe(true);
    expect(lastSync()?.effects).toEqual([
      expect.objectContaining({ id: "fx-1", type: "saturation", enabled: true, params: { value: 0 } }),
    ]);
  });

  it("pushes effect updates and removals", async () => {
    const store = useProjectStore.getState();
    await store.executeAction(action("effect/add", { clipId: "clip-1", effectType: "saturation", params: { value: 0 }, effectId: "fx-1" }));
    await useProjectStore.getState().executeAction(action("effect/update", { clipId: "clip-1", effectId: "fx-1", params: { value: 1.5 } }));
    expect(lastSync()?.effects).toEqual([expect.objectContaining({ id: "fx-1", params: { value: 1.5 } })]);
    await useProjectStore.getState().executeAction(action("effect/remove", { clipId: "clip-1", effectId: "fx-1" }));
    expect(lastSync()?.effects).toEqual([]);
  });

  it("pushes a colour grade set by a plain action", async () => {
    const result = await useProjectStore.getState().executeAction(action("clip/setColorGrading", {
      clipId: "clip-1", colorGrading: { temperature: 25 },
    }));
    expect(result.success).toBe(true);
    expect(lastSync()?.colorGrading).toEqual(expect.objectContaining({ temperature: 25 }));
  });

  it("leaves the bridge alone for actions that do not change a clip's look", async () => {
    await useProjectStore.getState().executeAction(action("clip/move", { clipId: "clip-1", startTime: 1 }));
    expect(bridge.deserialize).not.toHaveBeenCalled();
  });
});
