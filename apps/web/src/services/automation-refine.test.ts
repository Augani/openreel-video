import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphicsEngine, TitleEngine, type Project } from "@openreel/core";
import { serializeProjectToAutomationManifest } from "./automation-draft-manifest";
import {
  batchReplaceSubtitleText,
  deleteSubtitleAndCutSegment,
} from "./automation-refine";
import { loadEngineModules } from "./lazy-engines";
import { createEmptyProject } from "../stores/project";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";

function createTestProject(): Project {
  const base = createEmptyProject("Refine Test", {
    width: 1080,
    height: 1920,
    frameRate: 30,
  });
  return {
    ...base,
    mediaLibrary: {
      items: [
        {
          id: "m-1",
          name: "oral.mp4",
          type: "video",
          fileHandle: null,
          blob: null,
          metadata: {
            duration: 10,
            width: 1080,
            height: 1920,
            frameRate: 30,
            codec: "mp4",
            sampleRate: 48000,
            channels: 2,
            fileSize: 0,
            hasVideo: true,
            hasAudio: true,
          },
          thumbnailUrl: null,
          waveformData: null,
          isPlaceholder: true,
        },
      ],
    },
    timeline: {
      ...base.timeline,
      duration: 10,
      tracks: [
        {
          id: "track-v1",
          type: "video",
          name: "Video 1",
          role: "general",
          mode: "standard",
          locked: false,
          hidden: false,
          muted: false,
          solo: false,
          transitions: [],
          clips: [
            {
              id: "clip-1",
              mediaId: "m-1",
              trackId: "track-v1",
              startTime: 0,
              duration: 10,
              inPoint: 0,
              outPoint: 10,
              effects: [],
              audioEffects: [],
              transform: {
                position: { x: 0, y: 0 },
                scale: { x: 1, y: 1 },
                rotation: 0,
                anchor: { x: 0.5, y: 0.5 },
                opacity: 1,
                fitMode: "contain",
              },
              volume: 1,
              keyframes: [],
              speed: 1,
              reversed: false,
            },
          ],
        },
      ],
      subtitles: [
        {
          id: "sub-1",
          startTime: 0,
          endTime: 2,
          text: "第一句剪映测试",
        },
        {
          id: "sub-2",
          startTime: 2,
          endTime: 5,
          text: "废话片段需要裁掉",
        },
        {
          id: "sub-3",
          startTime: 5,
          endTime: 8,
          text: "最后一句剪映结束",
        },
      ],
    },
  };
}

describe("automation-refine", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadEngineModules();
    useEngineStore.setState({
      titleEngine: new TitleEngine(),
      graphicsEngine: new GraphicsEngine(),
    });
    useProjectStore.getState().loadProject(createTestProject());
  });

  it("replaces matching subtitle text in batch", () => {
    expect(batchReplaceSubtitleText("", "OpenReel")).toBe(0);
    expect(batchReplaceSubtitleText("不存在", "OpenReel")).toBe(0);

    const count = batchReplaceSubtitleText("剪映", "OpenReel");
    expect(count).toBe(2);

    const subtitles = useProjectStore.getState().project.timeline.subtitles;
    expect(subtitles.map((s) => s.text)).toEqual([
      "第一句OpenReel测试",
      "废话片段需要裁掉",
      "最后一句OpenReel结束",
    ]);
  });

  it("cuts a sentence from the timeline and shifts later subtitles earlier", async () => {
    const result = await deleteSubtitleAndCutSegment("sub-2");
    expect(result).toEqual({ removedSubtitle: true, cutClips: 1 });

    const state = useProjectStore.getState().project;
    expect(state.timeline.subtitles.map((s) => s.id)).toEqual(["sub-1", "sub-3"]);
    expect(state.timeline.subtitles[1]).toMatchObject({
      startTime: 2,
      endTime: 5,
    });

    const clips = state.timeline.tracks[0].clips;
    expect(clips).toHaveLength(2);
    expect(clips[0]).toMatchObject({ startTime: 0, duration: 2 });
    expect(clips[1]).toMatchObject({ startTime: 2, duration: 5 });
  });

  it("keeps continuous BGM music tracks uncut in the middle and trims their tail instead", async () => {
    const base = createTestProject();
    const withMusic = {
      ...base,
      mediaLibrary: {
        items: [
          ...base.mediaLibrary.items,
          {
            ...base.mediaLibrary.items[0],
            id: "m-bgm",
            name: "bgm.mp3",
            type: "audio" as const,
            metadata: {
              ...base.mediaLibrary.items[0].metadata,
              hasVideo: false,
              hasAudio: true,
              frameRate: 0,
            },
          },
        ],
      },
      timeline: {
        ...base.timeline,
        tracks: [
          ...base.timeline.tracks,
          {
            id: "track-music",
            type: "audio" as const,
            name: "BGM",
            role: "music" as const,
            mode: "standard" as const,
            locked: false,
            hidden: false,
            muted: false,
            solo: false,
            transitions: [],
            clips: [
              {
                ...base.timeline.tracks[0].clips[0],
                id: "clip-bgm",
                mediaId: "m-bgm",
                trackId: "track-music",
                volume: 0.25,
              },
            ],
          },
        ],
      },
    };
    useProjectStore.getState().loadProject(withMusic);

    const result = await deleteSubtitleAndCutSegment("sub-2");
    expect(result).toEqual({ removedSubtitle: true, cutClips: 1 });

    const state = useProjectStore.getState().project;
    expect(state.timeline.tracks[0].clips).toHaveLength(2);
    const musicClips = state.timeline.tracks[1].clips;
    expect(musicClips).toHaveLength(1);
    expect(musicClips[0]).toMatchObject({
      id: "clip-bgm",
      startTime: 0,
      duration: 7,
      outPoint: 7,
    });
  });

  it("emits an empty subtitles array for clean no-subtitle draft serialization", () => {
    const project = useProjectStore.getState().project;
    const clean = serializeProjectToAutomationManifest(project, null, {
      includeSubtitles: false,
    });
    expect(clean.subtitles).toEqual([]);
    expect(clean.tracks[0].clips).toHaveLength(1);
  });
});
