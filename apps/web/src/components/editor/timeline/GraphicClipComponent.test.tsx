import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getBuiltInGraphicTemplate, resolveParamValues, type GraphicInstance } from "@openreel/core";
import { useUIStore } from "../../../stores/ui-store";
import { useProjectStore } from "../../../stores/project-store";
import { GraphicClipComponent } from "./GraphicClipComponent";
import { isTimelineClipPinned } from "./visible-clips";

const commands = vi.hoisted(() => ({
  moveGraphicCommand: vi.fn(async () => {}),
  resizeGraphicCommand: vi.fn(async () => {}),
  ungroupGraphicCommand: vi.fn(),
}));
vi.mock("../../../services/graphic-commands", () => commands);

const template = getBuiltInGraphicTemplate("builtin-lt-classic-bar")!;
const instance: GraphicInstance = {
  id: "graphic-1", name: "Lower third", trackId: "titles",
  startTime: 2, duration: 5, template, values: resolveParamValues(template, {}),
};
const anchor = "graphic-1-title";

function renderGraphic() {
  const select = vi.fn();
  const { unmount } = render(
    <GraphicClipComponent
      instance={instance}
      anchorId={anchor}
      pixelsPerSecond={100}
      isSelected={false}
      allTracks={[]}
      onSelect={select}
    />,
  );
  const bar = screen.getByRole("button", { name: "Select graphic Lower third" });
  return { bar, select, unmount };
}

beforeEach(() => {
  useProjectStore.getState().createNewProject("Graphic gestures");
  useUIStore.setState({ snapSettings: { ...useUIStore.getState().snapSettings, enabled: false } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
});

describe("graphic bar gestures", () => {
  it("selects the anchor, pins the instance and commits the last move before paint", async () => {
    const { bar, select } = renderGraphic();
    fireEvent.mouseDown(bar, { button: 0, clientX: 300 });
    expect(select).toHaveBeenCalledWith(anchor, false);
    expect(isTimelineClipPinned(anchor)).toBe(false);
    expect(isTimelineClipPinned(instance.id)).toBe(true);
    await act(async () => {
      fireEvent.mouseMove(window, { clientX: 350 });
      fireEvent.mouseMove(window, { clientX: 425 });
      fireEvent.mouseUp(window);
    });
    expect(commands.moveGraphicCommand).toHaveBeenCalledOnce();
    expect(commands.moveGraphicCommand).toHaveBeenCalledWith(instance.id, { startTime: 3.25 });
    expect(isTimelineClipPinned(instance.id)).toBe(false);
  });

  it.each(["blur", "pointercancel", "unmount"])("releases a trim on %s without committing it", (reason) => {
    const { bar, unmount } = renderGraphic();
    document.body.style.cursor = "crosshair";
    document.body.style.userSelect = "text";
    fireEvent.mouseDown(bar.querySelector('[data-timeline-trim="right"]')!, { button: 0, clientX: 700 });
    fireEvent.mouseMove(window, { clientX: 730 });
    expect(isTimelineClipPinned(instance.id)).toBe(true);
    if (reason === "unmount") unmount();
    else fireEvent(window, new Event(reason));
    expect(isTimelineClipPinned(instance.id)).toBe(false);
    expect(document.body.style.cursor).toBe("crosshair");
    expect(document.body.style.userSelect).toBe("text");
    fireEvent.mouseUp(window);
    expect(commands.resizeGraphicCommand).not.toHaveBeenCalled();
  });
});
