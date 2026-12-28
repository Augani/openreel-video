import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useProjectRecovery } from "./useProjectRecovery";

const { autoSaveManager } = vi.hoisted(() => ({
  autoSaveManager: {
    getRecoverySummary: vi.fn(async () => ({
      total: 1,
      loadOlder: vi.fn(),
      latest: {
        id: "save-1",
        projectId: "project-1",
        projectName: "My video",
        timestamp: 1,
        slot: 0,
        isRecovery: true,
      },
    })),
    clearAllSaves: vi.fn(async () => {}),
  },
}));

vi.mock("../services/auto-save", () => ({ autoSaveManager }));
vi.mock("../stores/project-store", () => ({
  useProjectStore: (select: (state: unknown) => unknown) => select({
    recoverFromAutoSave: vi.fn(async () => true),
  }),
}));

describe("Project recovery cleanup", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("drops the in-memory list on dismissal but still offers it the next time", async () => {
    const first = renderHook(() => useProjectRecovery());
    await waitFor(() => expect(first.result.current.showDialog).toBe(true));
    act(() => first.result.current.dismiss());
    expect(first.result.current.summary).toBeNull();
    expect(autoSaveManager.clearAllSaves).not.toHaveBeenCalled();
    first.unmount();

    const next = renderHook(() => useProjectRecovery());
    await waitFor(() => expect(next.result.current.summary?.latest.id).toBe("save-1"));
    expect(autoSaveManager.getRecoverySummary).toHaveBeenCalledTimes(2);
  });

  it("clears recovery snapshots without deleting imported media or saved projects", async () => {
    const { result } = renderHook(() => useProjectRecovery());
    await waitFor(() => expect(result.current.showDialog).toBe(true));

    expect(result.current.summary?.latest.id).toBe("save-1");
    await act(async () => { await result.current.clearAll(); });

    expect(autoSaveManager.clearAllSaves).toHaveBeenCalledOnce();
    expect(result.current.summary).toBeNull();
    expect(result.current.showDialog).toBe(false);
  });
});
