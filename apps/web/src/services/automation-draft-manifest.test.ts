import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphicsEngine, TitleEngine } from "@openreel/core";
import {
  deliverAutomationDraft,
  isAutomationManifestData,
  loadAutomationManifestFromUrl,
  parseAutomationManifest,
  resolveMediaUrl,
  serializeProjectToAutomationManifest,
  type AutomationDraftManifestV1,
} from "./automation-draft-manifest";
import { useAutomationHandoffStore } from "../stores/automation-handoff-store";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";

vi.mock("./auto-save", () => ({
  autoSaveManager: {
    forceSave: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("./media-storage", () => ({
  saveMediaBlob: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../utils/media-recovery", () => ({
  generateThumbnailFromBlob: vi.fn().mockResolvedValue(null),
}));

vi.mock("./lazy-engines", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lazy-engines")>();
  return {
    ...actual,
    loadEngineModules: vi.fn().mockImplementation(() => actual.loadEngineModules()),
  };
});

const sampleManifest: AutomationDraftManifestV1 = {
  schema: "openreel-automation-draft",
  version: 1,
  taskId: "oral-task-42",
  title: "口播精修任务",
  canvas: { width: 1080, height: 1920, frameRate: 30 },
  callbackUrl: "https://hook.example.com/callback",
  reviewPoints: [
    {
      id: "rp-1",
      time: 3.5,
      label: "核对错别字",
      reason: "低置信度",
      severity: "warning",
    },
  ],
  media: [
    {
      id: "m-1",
      name: "clip.mp4",
      type: "video",
      url: "./media/clip.mp4",
      duration: 12,
      width: 1080,
      height: 1920,
      frameRate: 30,
    },
    {
      id: "m-2",
      name: "missing.mp3",
      type: "audio",
      url: "./media/missing.mp3",
      duration: 10,
    },
  ],
  tracks: [
    {
      id: "t-v1",
      name: "主口播",
      type: "video",
      clips: [
        {
          id: "c-1",
          mediaId: "m-1",
          startTime: 0,
          duration: 8,
          inPoint: 1,
          outPoint: 9,
          volume: 0.9,
          speed: 1.1,
        },
      ],
    },
  ],
  subtitles: [
    {
      id: "s-1",
      startTime: 0.5,
      endTime: 3.5,
      text: "原始字幕",
    },
  ],
};

describe("automation-draft-manifest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAutomationHandoffStore.getState().clearSession();
    useEngineStore.setState({
      titleEngine: new TitleEngine(),
      graphicsEngine: new GraphicsEngine(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("identifies and parses valid automation manifests", () => {
    expect(isAutomationManifestData(sampleManifest)).toBe(true);
    expect(isAutomationManifestData({ tracks: [], materials: {} })).toBe(false);

    const parsed = parseAutomationManifest(sampleManifest);
    expect(parsed.taskId).toBe("oral-task-42");
    expect(parsed.media).toHaveLength(2);
    expect(parsed.tracks[0].clips[0]).toMatchObject({
      mediaId: "m-1",
      duration: 8,
      inPoint: 1,
      outPoint: 9,
    });
  });

  it("resolves relative media URLs against the manifest URL", () => {
    expect(
      resolveMediaUrl(
        "./media/clip.mp4",
        "https://cdn.example.com/jobs/42/draft.json",
      ),
    ).toBe("https://cdn.example.com/jobs/42/media/clip.mp4");
  });

  it("loads manifest from URL, preserves missing media gracefully, and sets handoff session", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/draft.json")) {
        return new Response(JSON.stringify(sampleManifest), { status: 200 });
      }
      if (url.endsWith("/media/clip.mp4")) {
        return new Response(new Blob(["video-bytes"], { type: "video/mp4" }), {
          status: 200,
        });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadAutomationManifestFromUrl(
      "https://cdn.example.com/jobs/42/draft.json",
      { callbackToken: "secret-123" },
    );

    expect(result.report).toMatchObject({
      projectName: "口播精修任务",
      trackCount: 1,
      clipCount: 1,
      subtitleCount: 1,
      matchedMedia: 1,
      missingMedia: ["missing.mp3"],
      duration: 8,
    });
    expect(useProjectStore.getState().project.id).toBe(result.project.id);
    expect(useAutomationHandoffStore.getState().session).toMatchObject({
      projectId: result.project.id,
      taskId: "oral-task-42",
      callbackUrl: "https://hook.example.com/callback",
      callbackToken: "secret-123",
      mediaUrlById: {
        "m-1": "./media/clip.mp4",
        "m-2": "./media/missing.mp3",
      },
    });
  });

  it("round-trips project edits and delivers to callbackUrl with Authorization header", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/draft.json")) {
        return new Response(JSON.stringify(sampleManifest), { status: 200 });
      }
      if (url.endsWith("/media/clip.mp4")) {
        return new Response(new Blob(["video"], { type: "video/mp4" }), { status: 200 });
      }
      if (url === "https://hook.example.com/callback") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { project } = await loadAutomationManifestFromUrl(
      "https://cdn.example.com/jobs/42/draft.json",
      { callbackToken: "tok-99" },
    );

    const editedProject = {
      ...project,
      timeline: {
        ...project.timeline,
        subtitles: project.timeline.subtitles.map((sub) => ({
          ...sub,
          text: "人工修改后的字幕",
        })),
      },
    };
    const session = useAutomationHandoffStore.getState().session;
    const serialized = serializeProjectToAutomationManifest(editedProject, session);
    expect(serialized.subtitles?.[0].text).toBe("人工修改后的字幕");
    expect(serialized.media[0].url).toBe("./media/clip.mp4");

    const delivery = await deliverAutomationDraft(editedProject, session);
    expect(delivery.mode).toBe("callback");
    expect(delivery.status).toBe(200);

    const callbackCall = fetchMock.mock.calls.find(
      ([target]) => String(target) === "https://hook.example.com/callback",
    );
    expect(callbackCall).toBeDefined();
    const init = callbackCall?.[1];
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer tok-99");
    expect(useAutomationHandoffStore.getState().session?.deliveredAt).toBeTypeOf("number");
  });

  it("loads proxyUrl for browser preview while preserving original url in serialized callback manifest", async () => {
    const manifestWithProxy: AutomationDraftManifestV1 = {
      ...sampleManifest,
      media: [
        {
          id: "m-1",
          name: "clip.mp4",
          type: "video",
          url: "./media/clip.mp4",
          proxyUrl: "./media/clip.proxy.mp4",
          duration: 12,
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/draft.json")) {
        return new Response(JSON.stringify(manifestWithProxy), { status: 200 });
      }
      if (url.endsWith("/media/clip.proxy.mp4")) {
        return new Response(new Blob(["proxy-bytes"], { type: "video/mp4" }), {
          status: 200,
        });
      }
      return new Response("Unexpected fetch", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadAutomationManifestFromUrl(
      "https://cdn.example.com/jobs/42/draft.json",
    );
    expect(result.report.matchedMedia).toBe(1);
    expect(
      fetchMock.mock.calls.some(([target]) =>
        String(target).endsWith("/media/clip.proxy.mp4"),
      ),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(([target]) =>
        String(target).endsWith("/media/clip.mp4"),
      ),
    ).toBe(false);

    const serialized = serializeProjectToAutomationManifest(
      result.project,
      useAutomationHandoffStore.getState().session,
    );
    expect(serialized.media[0].url).toBe("./media/clip.mp4");
  });
});
