import { useColorMonitorStore } from "../../../stores/color-monitor-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Clip, Project } from "@openreel/core";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { useProjectStore } from "../../../stores/project-store";
import { GreenScreenSection } from "./GreenScreenSection";

const clipId = "keyed-clip";

const buildProject = (): Project => {
  const project = createEmptyProject("Green screen");
  const clip: Clip = {
    id: clipId,
    mediaId: "media-1",
    trackId: "track-1",
    startTime: 0,
    duration: 4,
    inPoint: 0,
    outPoint: 4,
    effects: [],
    audioEffects: [],
    transform: {
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
    },
    volume: 1,
    keyframes: [],
  };
  return {
    ...project,
    timeline: {
      ...project.timeline,
      duration: 4,
      tracks: [
        {
          id: "track-1",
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
  };
};


describe("Green screen inspector", () => {
  beforeEach(() => {
    useProjectStore.getState().createNewProject();
    useProjectStore.setState({ project: { ...buildProject(), id: useProjectStore.getState().project.id } });
  });
  afterEach(cleanup);

  it("edits the dropped instance and arms the Program monitor to sample it", async () => {
    const store = useProjectStore.getState();
    const a = await store.addVideoEffect(clipId, "chromaKey", { tolerance: 0.4 });
    const b = await store.addVideoEffect(clipId, "chromaKey", { tolerance: 0.7 });
    render(<GreenScreenSection clipId={clipId} effectId={b!.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Pick color from preview" }));
    expect(useColorMonitorStore.getState().keyPicker).toEqual({ clipId, effectId: b!.id });
    fireEvent.click(screen.getByRole("button", { name: "Cancel color pick" }));
    expect(useColorMonitorStore.getState().keyPicker).toBeNull();
    fireEvent.click(screen.getByLabelText("Enable chroma key"));
    await vi.waitFor(() => expect(store.getVideoEffect(clipId, b!.id)?.enabled).toBe(false));
    expect(store.getVideoEffect(clipId, a!.id)?.enabled).toBe(true);
    await act(async () => { await store.undo(); });
    expect(store.getVideoEffect(clipId, b!.id)?.enabled).toBe(true);
  });
});
