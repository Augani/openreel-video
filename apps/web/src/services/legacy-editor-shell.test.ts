import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptLegacyShell } from "./legacy-editor-shell";

const entry = "/assets/index-a1b2c3d4.js";
const timeline = "/assets/EditorInterface-11111111.js";
const style = "/assets/editor-abcdef01.css";
const root = location.origin + "/";
const now = new Date("2026-12-26T02:00:00Z").getTime();
const stamp = (ms: number) => new Date(ms).toUTCString();

interface Options {
  path?: string; url?: string; status?: number; redirected?: boolean;
  headers?: Record<string, string>; timelineType?: string; savedAt?: number;
}

function setup(overrides: Options = {}) {
  const shell = new Response('<script data-openreel-entry type="module" crossorigin src="' + (overrides.path ?? entry) + '"></script>', {
    status: overrides.status ?? 200,
    headers: { "Content-Type": "text/html; charset=utf-8", Date: stamp(now), ...overrides.headers },
  });
  Object.defineProperties(shell, {
    url: { value: overrides.url ?? root },
    redirected: { value: overrides.redirected ?? false },
  });
  const previous = new Response("working version", { headers: { Date: stamp(overrides.savedAt ?? 0) } });
  const assets = [entry, timeline, style].map(path => ({ url: location.origin + path }));
  const keys = vi.fn().mockResolvedValue(assets);
  const put = vi.fn();
  const dynamic = {
    keys,
    match: vi.fn(async (path: string) => {
      if (path === "/") return shell;
      const type = path.endsWith(".css") ? "text/css" : path.endsWith(timeline) ? overrides.timelineType : undefined;
      return new Response("module", { headers: { "Content-Type": type ?? "application/javascript" } });
    }),
  };
  const saved = { match: vi.fn().mockResolvedValue(previous), put };
  vi.stubGlobal("caches", { open: vi.fn(async (name: string) => name === "openreel-static-v2" ? saved : dynamic) });
  vi.stubGlobal("performance", { getEntriesByType: () => [{ name: location.origin + style }] });
  const run = () => adoptLegacyShell([{ name: location.origin + timeline } as PerformanceEntry]);
  return { run, keys, put, shell, dynamic, assets };
}

describe("one-time migration of an unversioned worker's offline page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const script = document.createElement("script");
    script.type = "module";
    script.dataset.openreelEntry = "";
    script.src = entry;
    document.head.append(script);
  });
  afterEach(() => {
    document.head.querySelector("script[data-openreel-entry]")?.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits for the previously controlled editor module and preserves the original response", async () => {
    const { run, keys, put, shell, assets } = setup();
    keys.mockResolvedValueOnce(assets.filter(({ url }) => !url.endsWith(timeline)));
    const work = run();
    await vi.advanceTimersByTimeAsync(30);
    expect(put).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await work;
    expect(keys).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledWith("/", shell);
    expect(shell.bodyUsed).toBe(false);
  });
  it("leaves the working offline editor in place if a module is still missing", async () => {
    const { run, keys, put, assets } = setup();
    keys.mockResolvedValue(assets.slice(0, 2));
    const work = run();
    await vi.runAllTimersAsync();
    await work;
    expect(keys.mock.calls.length).toBeLessThanOrEqual(5);
    expect(put).not.toHaveBeenCalled();
  });
  const unsafe: Options[] = [
    { path: "/assets/index-older.js" }, { url: root + "?private=1" }, { url: "https://other.invalid/" },
    { redirected: true }, { status: 503 }, { headers: { "Cache-Control": "private" } },
    { headers: { "Cache-Control": "no-store" } }, { headers: { Vary: "Origin, Cookie" } },
    { headers: { "Content-Type": "application/json" } }, { headers: { Date: "" } },
    { timelineType: "text/html" }, { savedAt: now + 1000 }, { savedAt: now },
  ];
  it.each(unsafe)("does not promote an unsafe or older candidate %j", async (overrides) => {
    const { run, put } = setup(overrides);
    await run();
    expect(put).not.toHaveBeenCalled();
  });
});
