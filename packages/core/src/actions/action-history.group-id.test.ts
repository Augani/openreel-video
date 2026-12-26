import { afterEach, describe, expect, it, vi } from "vitest";
import type { Action } from "../types/actions";
import { ActionHistory } from "./action-history";

const action = (id: string, type: string, clipId?: string): Action =>
  ({ id, type, timestamp: 0, params: { clipId } });

describe("ActionHistory group identity", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps two explicit groups started in the same millisecond separately undoable", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const history = new ActionHistory();

    history.beginGroup("AI turn 1");
    history.push(action("one", "project/applyEditSnapshot"), action("undo-one", "inverse"));
    history.endGroup();
    history.beginGroup("AI turn 2");
    history.push(action("two", "project/applyEditSnapshot"), action("undo-two", "inverse"));
    history.endGroup();

    expect(history.undoGroup().map((a) => a.id)).toEqual(["undo-two"]);
    expect(history.undoGroup().map((a) => a.id)).toEqual(["undo-one"]);
    expect(history.redoGroup().map((a) => a.id)).toEqual(["one"]);
    expect(history.redoGroup().map((a) => a.id)).toEqual(["two"]);
  });

  it.each(["audio/setVolume", "clip/move"])("keeps two rapid gestures on different clips apart (%s)", (secondType) => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const history = new ActionHistory();
    history.push(action("a1", "audio/setVolume", "a"), action("undo-a1", "inverse"));
    history.push(action("a2", "audio/setVolume", "a"), action("undo-a2", "inverse"));
    history.push(action("b1", secondType, "b"), action("undo-b1", "inverse"));
    history.push(action("b2", secondType, "b"), action("undo-b2", "inverse"));

    expect(history.undoGroup().map((a) => a.id)).toEqual(["undo-b2", "undo-b1"]);
    expect(history.undoGroup().map((a) => a.id)).toEqual(["undo-a2", "undo-a1"]);
    expect(history.canUndo()).toBe(false);
    expect(history.redoGroup().map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(history.redoGroup().map((a) => a.id)).toEqual(["b1", "b2"]);
    expect(history.canRedo()).toBe(false);
  });
});
