import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useRouter } from "./use-router";

afterEach(() => {
  window.location.hash = "";
  window.history.replaceState(null, "", window.location.pathname);
});

describe("useRouter", () => {
  it("reads automation handoff parameters from window.location.search", () => {
    window.history.replaceState(
      null,
      "",
      "/?manifest=https%3A%2F%2Fexample.com%2Fdraft.json&taskId=oral-1",
    );

    const { result } = renderHook(() => useRouter());

    expect(result.current.params.manifest).toBe("https://example.com/draft.json");
    expect(result.current.params.taskId).toBe("oral-1");
  });

  it("opens stale Motion Creator links in the video editor", () => {
    window.location.hash = "#/motion?compositionId=comp-1";

    const { result } = renderHook(() => useRouter());

    expect(result.current.route).toBe("editor");
  });

  it("normalizes Motion Creator navigation to the video editor", () => {
    const { result } = renderHook(() => useRouter());

    act(() => result.current.navigate("motion", { compositionId: "comp-1" }));

    expect(window.location.hash).toBe("#/editor");
  });
});
