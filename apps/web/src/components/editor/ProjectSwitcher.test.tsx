import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProjectSwitcher } from "./ProjectSwitcher";

const mocks = vi.hoisted(() => ({state: {project: {id: "project", name: "Project A"}, hasOpenProject: true, forceSave: vi.fn(), createNewProject: vi.fn(), recoverFromAutoSave: vi.fn(), renameProject: vi.fn()}, check: vi.fn(), error: vi.fn()}));
vi.mock("../../stores/project-store", () => ({ useProjectStore: Object.assign(() => mocks.state, {getState: () => mocks.state}) }));
vi.mock("../../stores/notification-store", () => ({toast: {error: mocks.error}}));
vi.mock("../../services/auto-save", () => ({ autoSaveManager: { getOtherRecentProjects: mocks.check } }));
vi.mock("./ProjectPackageDialog", () => ({ ProjectPackageDialog: () => { throw new Error("Failed to fetch dynamically imported module"); } }));

function page(name: string, hasMore = false) {
  return {
    saves: [{ id: name + "-slot-0", projectId: name, projectName: name, timestamp: Date.now(), slot: 0, isRecovery: true }],
    hasMore,
  };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => { vi.clearAllMocks(); mocks.check.mockResolvedValue({ saves: [], hasMore: false }); mocks.state.forceSave.mockResolvedValue(undefined); mocks.state.recoverFromAutoSave.mockResolvedValue(true); });

describe("project menu loading", () => {
  it("requests the next page once near the bottom and opens an older save", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.check
      .mockResolvedValueOnce(page("First", true))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<ProjectSwitcher />);
    expect(mocks.check).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Project A" }));
    await screen.findByRole("button", { name: "Open First" });
    expect(mocks.check).toHaveBeenCalledWith(10, ["project"]);
    const list = screen.getByRole("group", { name: "Recent Projects" });
    Object.defineProperties(list, { clientHeight: { value: 200 }, scrollHeight: { value: 600 } });
    fireEvent.scroll(list, { target: { scrollTop: 50 } });
    expect(mocks.check).toHaveBeenCalledTimes(1);
    fireEvent.scroll(list, { target: { scrollTop: 380 } });
    fireEvent.scroll(list, { target: { scrollTop: 400 } });
    expect(mocks.check).toHaveBeenCalledTimes(2);
    expect(mocks.check).toHaveBeenLastCalledWith(10, ["project", "First"]);
    expect(list).toHaveAttribute("aria-busy", "true");
    await act(async () => finish(page("Earlier")));
    expect(screen.queryByRole("button", { name: "More" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Earlier" }));
    await waitFor(() => expect(mocks.state.recoverFromAutoSave).toHaveBeenCalledWith("Earlier-slot-0"));
    expect(mocks.state.forceSave).toHaveBeenCalledOnce();
  });

  it("keeps loaded rows on failure and moves focus to the first new row on retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.check
      .mockResolvedValueOnce(page("First", true))
      .mockRejectedValueOnce(new Error("Connection closed"))
      .mockResolvedValueOnce(page("Second"));
    render(<ProjectSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: "Project A" }));
    const more = await screen.findByRole("button", { name: "More" });
    more.focus();
    fireEvent.click(more);
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(retry).toHaveFocus();
    expect(screen.getByRole("button", { name: "Open First" })).toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByRole("button", { name: "Open Second" })).toHaveFocus();
    expect(mocks.check).toHaveBeenLastCalledWith(10, ["project", "First"]);
  });

  it("ignores a delayed result from a previous opening", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.check.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(page("Current"));
    render(<ProjectSwitcher />);
    const trigger = screen.getByRole("button", { name: "Project A" });
    fireEvent.click(trigger);
    await screen.findByRole("status");
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    await screen.findByRole("button", { name: "Open Current" });
    await act(async () => finish(page("Stale")));
    expect(screen.queryByRole("button", { name: "Open Stale" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Current" })).toBeInTheDocument();
  });

  it("saves current work before creating a new project", async () => {
    let finish!: () => void;
    mocks.state.forceSave.mockReturnValueOnce(new Promise<void>(resolve => {finish = resolve;}));
    render(<ProjectSwitcher/>);
    fireEvent.click(screen.getByRole("button", {name: "Project A"}));
    fireEvent.click(await screen.findByRole("button", {name: "New Project"}));
    expect(mocks.state.forceSave).toHaveBeenCalledOnce();
    expect(mocks.state.createNewProject).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(mocks.state.createNewProject).toHaveBeenCalledOnce();
  });
  it("keeps the current project when saving before a switch fails", async () => {
    mocks.check.mockResolvedValue(page("Other draft"));
    mocks.state.forceSave.mockRejectedValueOnce(new Error("Storage full"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<ProjectSwitcher/>);
    fireEvent.click(screen.getByRole("button", {name: "Project A"}));
    fireEvent.click(await screen.findByRole("button", {name: "Open Other draft"}));
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(mocks.state.recoverFromAutoSave).not.toHaveBeenCalled();
    expect(screen.getByRole("button", {name: "Project A"})).toBeInTheDocument();
  });
  it("contains a failed backup dialog without unmounting the editor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<><div>Editor still available</div><ProjectSwitcher /></>);
    fireEvent.click(screen.getByRole("button", { name: "Project A" }));
    fireEvent.click(await screen.findByRole("button", { name: "Project backups" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Project backups couldn’t open");
    expect(screen.getByText("Editor still available")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Project A" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
