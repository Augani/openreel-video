import "../test/install-local-storage-mock";
import { StrictMode, useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useKieAIStore } from "../stores/kieai-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { BackgroundGenerations } from "./BackgroundGenerations";

const loader = vi.hoisted(() => ({ start: vi.fn(), mounted: vi.fn(), active: 0 }));

vi.mock("../hooks/useKieAIPoller", () => {
  loader.start();
  return {
    useKieAIPoller() {
      loader.mounted();
      useEffect(() => {
        loader.active++;
        return () => { loader.active--; };
      }, []);
    },
  };
});

afterEach(() => {
  cleanup();
  useKieAIStore.setState({ tasks: [] });
  useProjectStore.setState({ hasOpenProject: false });
});

it("ignores a late load after close and follows the active project's receipts", async () => {
  const origin = createEmptyProject("Origin");
  const other = createEmptyProject("Other");
  useProjectStore.setState({ hasOpenProject: false, project: origin });
  render(<StrictMode><BackgroundGenerations /></StrictMode>);
  act(() => useProjectStore.setState({ hasOpenProject: true }));
  act(() => useKieAIStore.getState().addTask({
    projectId: other.id, taskId: "remote", mediaId: "pending",
    type: "image", suggestedName: "output.png", createdAt: Date.now(),
  }));
  expect(loader.start).not.toHaveBeenCalled();

  act(() => useProjectStore.setState({ project: other }));
  // Close synchronously before the import's promise can resolve.
  act(() => useProjectStore.setState({ hasOpenProject: false }));
  await act(async () => vi.dynamicImportSettled());
  expect(loader.start).toHaveBeenCalledOnce();
  expect(loader.mounted).not.toHaveBeenCalled();

  act(() => useProjectStore.setState({ hasOpenProject: true }));
  await act(async () => vi.dynamicImportSettled());
  expect(loader.mounted).toHaveBeenCalled();
  expect(loader.active).toBe(1);
  act(() => useProjectStore.setState({ project: origin }));
  expect(loader.active).toBe(0);
  act(() => useProjectStore.setState({ project: other }));
  await act(async () => vi.dynamicImportSettled());
  expect(loader.active).toBe(1);
  act(() => useKieAIStore.getState().removeTask("remote"));
  expect(loader.active).toBe(0);
});
