import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationHandoffBanner } from "./AutomationHandoffBanner";
import { useAutomationHandoffStore } from "../../stores/automation-handoff-store";
import { useProjectStore } from "../../stores/project-store";
import { templateProjectFixture } from "../../test/template-fixture";

const mocks = vi.hoisted(() => ({
  seek: vi.fn().mockResolvedValue(undefined),
  deliver: vi.fn().mockResolvedValue({ mode: "callback", status: 200 }),
  download: vi.fn().mockReturnValue({ mode: "download", filename: "draft.json" }),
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

describe("AutomationHandoffBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const project = templateProjectFixture("Oral Edit");
    useProjectStore.setState({ project, hasOpenProject: true });
    useAutomationHandoffStore.getState().clearSession();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders nothing without a matching session", () => {
    const { container } = render(<AutomationHandoffBanner />);
    expect(container.firstChild).toBeNull();

    act(() => {
      useAutomationHandoffStore.getState().setSession({
        projectId: "other-project",
        title: "Other",
        mediaUrlById: {},
        reviewPoints: [],
      });
    });
    expect(container.firstChild).toBeNull();
  });

  it("seeks playhead on review point click and delivers edited draft", async () => {
    const project = useProjectStore.getState().project;
    useAutomationHandoffStore.getState().setSession({
      projectId: project.id,
      taskId: "task-101",
      title: project.name,
      callbackUrl: "https://hook.example.com/submit",
      mediaUrlById: {},
      reviewPoints: [
        {
          id: "rp-1",
          time: 12.4,
          label: "核对字幕",
          severity: "warning",
        },
      ],
    });

    render(<AutomationHandoffBanner />);
    expect(screen.getByText("task-101")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /0:12 核对字幕/ }));
    expect(mocks.seek).toHaveBeenCalledWith(12.4);

    fireEvent.click(screen.getByRole("button", { name: "Submit edited draft" }));
    await waitFor(() => expect(mocks.deliver).toHaveBeenCalledOnce());
  });
});
