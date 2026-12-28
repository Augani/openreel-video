import { StrictMode, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { RecoverySummary } from "../services/auto-save";
import { DesktopRecoveryDialog } from "./DesktopRecoveryDialog";

afterEach(cleanup);

const summary: RecoverySummary = {
  latest: {
    id: "last-save",
    projectId: "sequence",
    projectName: "Opening scene",
    timestamp: 1234,
    slot: 0,
    isRecovery: true,
  },
  total: 1,
  loadOlder: async () => [],
};

describe("Desktop recovery", () => {
  it("loads the local controls without committing a Suspense fallback", async () => {
    const recover = vi.fn();
    const view = render(
      <StrictMode>
        <Suspense fallback={<p>Waiting for controls</p>}>
          <DesktopRecoveryDialog summary={summary} onRecover={recover} onDismiss={vi.fn()} />
        </Suspense>
      </StrictMode>,
    );
    expect(view.queryByText("Waiting for controls")).toBeNull();
    const open = await view.findByRole("button", { name: "Recover Opening scene" });
    fireEvent.click(open);
    expect(recover).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledWith("last-save");
  });

  it("uses the latest dismiss callback when props change while opening", async () => {
    const previous = vi.fn();
    const current = vi.fn();
    const dialog = (dismiss: () => void) => (
      <DesktopRecoveryDialog summary={summary} onRecover={vi.fn()} onDismiss={dismiss} />
    );
    const view = render(dialog(previous));
    view.rerender(dialog(current));
    fireEvent.click(await view.findByRole("button", { name: "Start Fresh" }));
    expect(current).toHaveBeenCalledOnce();
    expect(previous).not.toHaveBeenCalled();
  });
});
