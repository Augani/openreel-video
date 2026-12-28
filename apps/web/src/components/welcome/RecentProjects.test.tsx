import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { autoSaveManager } from "../../services/auto-save";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { RecentProjects } from "./RecentProjects";

const mockRecoverFromAutoSave = vi.fn();
const mockTrack = vi.fn();

vi.mock("../../stores/project-store", () => ({
  useProjectStore: (selector: (state: unknown) => unknown) =>
    selector({ recoverFromAutoSave: mockRecoverFromAutoSave }),
}));

vi.mock("../../hooks/useAnalytics", () => ({
  AnalyticsEvents: { PROJECT_OPENED: "project_opened" },
  useAnalytics: () => ({ track: mockTrack }),
}));

describe("RecentProjects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("indexedDB", new IDBFactory());
  });

  afterEach(() => {
    cleanup();
    autoSaveManager.destroy();
    vi.unstubAllGlobals();
  });

  it("announces loading and shows the ten newest distinct projects", async () => {
    for (let i = 0; i < 12; i++) {
      const project = createEmptyProject("Draft " + i);
      await autoSaveManager.forceSave(project);
      await autoSaveManager.forceSave({ ...project, name: "Cut " + i });
    }

    render(<RecentProjects />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading recent projects...");
    expect(await screen.findByText("Recent Projects (10)")).toBeInTheDocument();
    const cards = screen.getAllByRole("button", { name: /^Open / });
    expect(cards.map(card => card.getAttribute("aria-label"))).toEqual(
      Array.from({ length: 10 }, (_, i) => "Open Cut " + (11 - i)),
    );
  });

  it("opens the latest save of the selected project", async () => {
    const project = createEmptyProject("Draft");
    await autoSaveManager.forceSave(project);
    await autoSaveManager.forceSave({ ...project, name: "Final cut" });
    mockRecoverFromAutoSave.mockResolvedValue(true);
    const onProjectSelected = vi.fn();

    render(<RecentProjects onProjectSelected={onProjectSelected} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Final cut" }));
    await waitFor(() => expect(onProjectSelected).toHaveBeenCalledOnce());
    expect(mockRecoverFromAutoSave).toHaveBeenCalledWith(project.id + "-slot-1");
    expect(mockTrack).toHaveBeenCalledWith("project_opened", { source: "recent_projects" });
  });

  it("removes the card without deleting the underlying save", async () => {
    const project = createEmptyProject("Project to Remove");
    await autoSaveManager.forceSave(project);
    render(<RecentProjects />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove from recent" }));
    expect(screen.getByText("No Recent Projects")).toBeInTheDocument();
    expect(await autoSaveManager.getMostRecentSave(project.id)).toMatchObject({
      projectName: project.name,
    });
  });
});
