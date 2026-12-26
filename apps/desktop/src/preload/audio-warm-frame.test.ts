import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertAudioWarmFrame, installAudioWarmFrame } from "./audio-warm-frame";

function fakeDocument(body: boolean) {
  const listeners = new Map<string, () => void>();
  const frame = {
    src: "",
    tabIndex: 0,
    style: { cssText: "" },
    attrs: {} as Record<string, string>,
    listeners: new Map<string, () => void>(),
    removed: false,
    setAttribute(name: string, value: string) {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void) {
      this.listeners.set(type, listener);
    },
    remove() {
      this.removed = true;
    },
  };
  const appended: unknown[] = [];
  return {
    frame,
    appended,
    listeners,
    doc: {
      readyState: "loading" as "loading" | "interactive" | "complete",
      body: body ? { appendChild: (node: unknown) => appended.push(node) } : null,
      createElement: () => frame,
      addEventListener: vi.fn((type: string, listener: () => void) => listeners.set(type, listener)),
    },
  };
}

describe("audio warm frame", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("embeds a sandboxed, hidden page of the warm scheme and removes it after it has loaded", () => {
    const { doc, frame, appended } = fakeDocument(true);
    const timers: Array<[() => void, number]> = [];
    insertAudioWarmFrame(doc, (fn, ms) => timers.push([fn, ms]));
    expect(frame.src).toBe("openreel-warm://audio/warm.html");
    expect(frame.attrs.sandbox).toBe("allow-scripts");
    expect(frame.attrs["aria-hidden"]).toBe("true");
    expect(frame.tabIndex).toBe(-1);
    expect(appended).toEqual([frame]);
    // A hard stop is armed up front; the load handler arms the short one.
    expect(timers.map(([, ms]) => ms)).toEqual([10_000]);
    frame.listeners.get("load")?.();
    expect(timers.map(([, ms]) => ms)).toEqual([10_000, 1500]);
    timers[1][0]();
    expect(frame.removed).toBe(true);
  });

  it("does nothing without a body and never throws", () => {
    const { doc, appended } = fakeDocument(false);
    expect(() => insertAudioWarmFrame(doc, vi.fn())).not.toThrow();
    expect(appended).toEqual([]);
    const broken = fakeDocument(true);
    broken.doc.createElement = () => { throw new Error("boom"); };
    expect(() => insertAudioWarmFrame(broken.doc, vi.fn())).not.toThrow();
    expect(broken.appended).toHaveLength(0);
  });

  it.each(["loading", "interactive", "complete"] as const)("ignores windows without the flag when %s", (readyState) => {
    const off = fakeDocument(true);
    off.doc.readyState = readyState;
    installAudioWarmFrame(off.doc, ["electron"], "--openreel-audio-warm");
    expect(off.listeners.size).toBe(0);
    expect(off.appended).toHaveLength(0);
  });

  it("starts once as the document becomes interactive", () => {
    const on = fakeDocument(true);
    installAudioWarmFrame(on.doc, ["electron", "--openreel-audio-warm"], "--openreel-audio-warm");
    expect(on.appended).toHaveLength(0);
    expect(on.doc.addEventListener).toHaveBeenCalledWith("readystatechange", expect.any(Function), { once: true });
    on.doc.readyState = "interactive";
    on.listeners.get("readystatechange")!();
    expect(on.appended).toEqual([on.frame]);
  });

  it.each(["interactive", "complete"] as const)("starts immediately if the document is already %s", (readyState) => {
    const { doc, listeners, appended, frame } = fakeDocument(true);
    doc.readyState = readyState;
    installAudioWarmFrame(doc, ["--warm"], "--warm");
    expect(listeners.size).toBe(0);
    expect(appended).toEqual([frame]);
  });
});
