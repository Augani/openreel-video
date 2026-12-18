import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationRefinePanel } from "./AutomationRefinePanel";
import { useAutomationHandoffStore } from "../../stores/automation-handoff-store";
import { useProjectStore } from "../../stores/project-store";
import { templateProjectFixture } from "../../test/template-fixture";

const mocks = vi.hoisted(() => ({
  seek: vi.fn().mockResolvedValue(undefined),
  deliver: vi.fn().mockResolvedValue({ mode: "callback", status: 200 }),
  download: vi.fn().mockReturnValue({ mode: "download", filename: "clean.json" }),
}));

vi.mock("../../bridges/playback-bridge", () => ({
  getPlaybackBridge: () => ({
    seek: mocks.seek,
  }),
}));

vi.mock("../../services/automation-draft-manifest", () => ({
  deliverAutomationDraft: mocks.deliver,
  downloadAutomationDraftJson: mocks.download,
}));

describe("AutomationRefinePanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const base = templateProjectFixture("Refine Panel");
    const project = {
      ...base,
      timeline: {
        ...base.timeline,
        subtitles: [
          { id: "s1", startTime: 1, endTime: 3, text: "旧文案一" },
          { id: "s2", startTime: 4, endTime: 6, text: "旧文案二" },
        ],
      },
    };
    useProjectStore.setState({ project, hasOpenProject: true });
    vi.spyOn(useProjectStore.getState(), "updateSubtitle");
    useAutomationHandoffStore.getState().setSession({
      projectId: project.id,
      taskId: "task-202",
      title: project.name,
      callbackUrl: "https://hook.example.com/submit",
      mediaUrlById: {},
      reviewPoints: [
        { id: "rp-1", time: 2.5, label: "检查口播", severity: "warning" },
      ],
    });
    useAutomationHandoffStore.getState().setRefinePanelOpen(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAutomationHandoffStore.getState().clearSession();
  });

  it("renders review points and subtitles, commits edits, batch replaces, and exports clean draft", () => {
    render(<AutomationRefinePanel />);

    expect(screen.getByText("检查口播")).toBeInTheDocument();
    const firstInput = screen.getByDisplayValue("旧文案一");
    fireEvent.change(firstInput, { target: { value: "新文案一" } });
    fireEvent.blur(firstInput);
    expect(useProjectStore.getState().updateSubtitle).toHaveBeenCalledWith("s1", {
      text: "新文案一",
    });

    fireEvent.change(screen.getByPlaceholderText("Find text"), {
      target: { value: "旧文案" },
    });
    fireEvent.change(screen.getByPlaceholderText("Replace with"), {
      target: { value: "新文案" },
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Replace all" }));
    });
    expect(useProjectStore.getState().updateSubtitle).toHaveBeenCalledWith("s2", {
      text: "新文案二",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Clean draft (no subtitles)" }),
    );
    expect(mocks.download).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ taskId: "task-202" }),
      { includeSubtitles: false },
    );
  });
});
