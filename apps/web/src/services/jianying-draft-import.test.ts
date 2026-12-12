import { describe, expect, it } from "vitest";
import { convertJianyingDraft } from "./jianying-draft-import";

const draft = {
  name: "",
  duration: 3_500_000,
  fps: 30,
  canvas_config: { width: 1080, height: 1920, ratio: "original" },
  materials: {
    videos: [{
      id: "video-1",
      type: "video",
      path: "C:\\draft\\clip.mp4",
      material_name: "clip.mp4",
      duration: 3_500_000,
      width: 1080,
      height: 1920,
    }],
    audios: [{
      id: "audio-1",
      type: "extract_music",
      path: "C:\\draft\\voice.wav",
      name: "voice.wav",
      duration: 2_000_000,
    }],
    texts: [{
      id: "text-1",
      type: "subtitle",
      content: JSON.stringify({
        text: "剪映字幕",
        styles: [{ fill: { content: { solid: { color: [1, 1, 1] } } } }],
      }),
    }],
  },
  tracks: [{
    id: "video-track",
    type: "video",
    name: "画面",
    segments: [
      {
        id: "video-segment-1",
        material_id: "video-1",
        target_timerange: { start: 0, duration: 2_000_000 },
        source_timerange: { start: 0, duration: 2_000_000 },
      },
      {
        id: "video-segment-2",
        material_id: "video-1",
        target_timerange: { start: 2_000_000, duration: 1_500_000 },
        source_timerange: { start: 500_000, duration: 1_500_000 },
      },
    ],
  }, {
    id: "audio-track",
    type: "audio",
    name: "克隆配音",
    segments: [{
      id: "audio-segment-1",
      material_id: "audio-1",
      target_timerange: { start: 500_000, duration: 2_000_000 },
      source_timerange: { start: 0, duration: 2_000_000 },
    }],
  }, {
    id: "text-track",
    type: "text",
    name: "字幕",
    segments: [{
      id: "text-segment-1",
      material_id: "text-1",
      target_timerange: { start: 800_000, duration: 1_200_000 },
      clip: { transform: { x: -0.198, y: -0.8 } },
    }],
  }],
};

describe("convertJianyingDraft", () => {
  it("converts video, audio, captions and timing into an editable project", () => {
    const result = convertJianyingDraft(
      draft,
      [{
        path: "素材/clip.mp4",
        file: new File(["video"], "clip.mp4", { type: "video/mp4" }),
      }],
      "湖边散步.zip",
      "湖边散步_v2/draft_content.json",
    );

    expect(result.project.settings).toMatchObject({ width: 1080, height: 1920, frameRate: 30 });
    expect(result.project.timeline.tracks).toHaveLength(2);
    expect(result.project.timeline.tracks[0].clips).toHaveLength(2);
    expect(result.project.timeline.tracks[1].clips[0]).toMatchObject({
      startTime: 0.5,
      duration: 2,
      volume: 1,
    });
    expect(result.project.timeline.subtitles[0]).toMatchObject({
      text: "剪映字幕",
      startTime: 0.8,
      endTime: 2,
      style: { position: "bottom" },
    });
    expect(result.report).toMatchObject({
      trackCount: 2,
      clipCount: 3,
      subtitleCount: 1,
      matchedMedia: 1,
      duration: 3.5,
    });
    expect(result.report.missingMedia).toEqual(["voice.wav"]);
  });
});
