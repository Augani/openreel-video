import { describe, expect, it } from "vitest";
import { isPickerDismissal } from "./recorder-store";

describe("isPickerDismissal", () => {
  it("treats the desktop picker's cancel (AbortError) as a dismissal", () => {
    expect(isPickerDismissal(new DOMException("Invalid capture constraints", "AbortError"))).toBe(true);
  });

  it("keeps permission refusals and other failures as errors", () => {
    expect(isPickerDismissal(new DOMException("Permission denied", "NotAllowedError"))).toBe(false);
    expect(isPickerDismissal(new DOMException("Could not start video source", "NotReadableError"))).toBe(false);
    expect(isPickerDismissal(new Error("boom"))).toBe(false);
    expect(isPickerDismissal(null)).toBe(false);
    expect(isPickerDismissal("AbortError")).toBe(false);
  });
});
