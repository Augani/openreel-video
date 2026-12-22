import { Component, StrictMode, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorRoute } from "./EditorRoute";
import { getLoadedEditor, loadEditorModule } from "./editor-loader";

vi.mock("./editor-loader", () => ({
  getLoadedEditor: vi.fn(() => null),
  loadEditorModule: vi.fn(),
}));

type EditorModule = Awaited<ReturnType<typeof loadEditorModule>>;
const editor: EditorModule = {
  EditorInterface: () => <p>Timeline</p>,
  importWithRetry: (load) => load(),
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("EditorRoute", () => {
  it("opens a preloaded editor on the first render", () => {
    vi.mocked(getLoadedEditor).mockReturnValue(editor.EditorInterface);
    const view = render(<EditorRoute fallback="Opening" />);
    expect(view.getByText("Timeline")).toBeTruthy();
    expect(loadEditorModule).not.toHaveBeenCalled();
  });

  it("renders as soon as an in-flight preload finishes, including in Strict Mode", async () => {
    let finish!: (module: EditorModule) => void;
    const pending = new Promise<EditorModule>((resolve) => {
      finish = resolve;
    });
    vi.mocked(loadEditorModule).mockReturnValue(pending);
    const view = render(
      <StrictMode>
        <EditorRoute fallback="Opening" />
      </StrictMode>,
    );
    expect(view.getByText("Opening")).toBeTruthy();
    await act(async () => finish(editor));
    expect(view.getByText("Timeline")).toBeTruthy();
    expect(view.queryByText("Opening")).toBeNull();
  });

  it("ignores a completed preload after leaving the editor", async () => {
    let finish!: (module: EditorModule) => void;
    const pending = new Promise<EditorModule>((resolve) => {
      finish = resolve;
    });
    vi.mocked(loadEditorModule).mockReturnValue(pending);
    const view = render(<EditorRoute fallback="Opening" />);
    view.rerender(<p>Home</p>);
    await act(async () => finish(editor));
    expect(view.getByText("Home")).toBeTruthy();
    expect(view.queryByText("Timeline")).toBeNull();
  });

  it("routes an import failure to the error boundary and retries on remount", async () => {
    class Boundary extends Component<{ children: ReactNode }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? "Could not open" : this.props.children;
      }
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(loadEditorModule).mockRejectedValueOnce(new Error("Chunk unavailable"));
    const view = render(
      <Boundary>
        <EditorRoute fallback="Opening" />
      </Boundary>,
    );
    expect(await view.findByText("Could not open")).toBeTruthy();
    vi.mocked(loadEditorModule).mockResolvedValue(editor);
    view.rerender(<EditorRoute fallback="Opening" />);
    expect(await view.findByText("Timeline")).toBeTruthy();
  });
});
