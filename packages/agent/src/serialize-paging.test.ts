import { describe, it, expect } from "vitest";
import { listClips, listTracks } from "./serialize";
import type { Project } from "@openreel/core/types/project";

function projectWithClips(n: number): Project {
  const clips = Array.from({ length: n }, (_, i) => ({
    id: `c${i}`,
    mediaId: `m${i}`,
    trackId: "t1",
    startTime: i,
    duration: 1,
    inPoint: 0,
    outPoint: 1,
    effects: [],
    audioEffects: [],
    volume: 1,
    keyframes: [],
  }));
  return {
    id: "p1",
    name: "Many",
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2 },
    timeline: {
      duration: n,
      subtitles: [],
      markers: [],
      tracks: [
        {
          id: "t1",
          type: "video",
          name: "V1",
          clips,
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

describe("listClips pagination", () => {
  it("returns all clips with no paging filter", () => {
    expect(listClips(projectWithClips(5))).toHaveLength(5);
  });

  it("jumps to the requested clips without reading or describing rows on either side", () => {
    const project = projectWithClips(6000);
    const clips = project.timeline.tracks[0].clips;
    for (const index of [0, 5996, 5999]) {
      Object.defineProperty(clips, index, { get() { throw new Error("read outside page"); } });
    }
    expect(listClips(project, { offset: 5997, limit: 2 }).map((clip) => clip.id)).toEqual(["c5997", "c5998"]);
    expect(listClips(project, { limit: 0 })).toEqual([]);
  });

  it("counts only matching media and time ranges across tracks, keeping global indices", () => {
    const project = projectWithClips(10);
    const [track] = project.timeline.tracks;
    const second = { ...track, id: "t2", clips: track.clips.map((clip) => ({ ...clip, trackId: "t2", id: "b" + clip.id })) };
    const multi = { ...project, timeline: { ...project.timeline, tracks: [track, second] } };
    const page = { offset: 1, limit: 1 };
    expect(listClips(multi, { mediaId: "m9", ...page })).toMatchObject([{ id: "bc9", trackIndex: 1 }]);
    expect(listClips(multi, { fromSec: 8.5, toSec: 9.5, offset: 1, limit: 2 })
      .map((clip) => clip.id)).toEqual(["c9", "bc8"]);
    expect(listClips(multi, { offset: 9, limit: 2 }).map((clip) => clip.id)).toEqual(["c9", "bc0"]);
    expect(listClips(multi, { trackIndex: 1, ...page })).toMatchObject([{ id: "bc1" }]);
    expect(listTracks(multi, page)).toMatchObject([{ id: "t2", index: 1 }]);
  });

  it("retains legacy slice semantics for unbounded, negative and fractional MCP bounds", () => {
    const project = projectWithClips(7);
    const all = listClips(project);
    for (const offset of [-5, 0, 1.75, 9]) {
      for (const limit of [undefined, -2, 0, 1.5, 3]) {
        const start = Math.max(0, offset);
        const end = limit === undefined ? undefined : start + Math.max(0, limit);
        expect(listClips(project, { offset, limit })).toEqual(all.slice(start, end));
      }
    }
  });

  it("applies limit", () => {
    const page = listClips(projectWithClips(10), { limit: 3 });
    expect(page).toHaveLength(3);
    expect(page[0].id).toBe("c0");
  });

  it("applies offset + limit", () => {
    const page = listClips(projectWithClips(10), { offset: 4, limit: 2 });
    expect(page.map((c) => c.id)).toEqual(["c4", "c5"]);
  });

  it("clamps offset past the end to an empty page", () => {
    expect(listClips(projectWithClips(3), { offset: 10, limit: 5 })).toHaveLength(0);
  });
});
