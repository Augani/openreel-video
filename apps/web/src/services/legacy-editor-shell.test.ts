import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptLegacyShell } from "./legacy-editor-shell";

const workerSource = readFileSync(join(__dirname, "../../public/sw.js"), "utf8");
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
    let stored = previous;
  const saved = { match: vi.fn(async () => stored), put };
  put.mockImplementation(async (_path: string, response: Response) => { stored = response; });
  const caches = { open: vi.fn(async (name: string) => name === "openreel-static-v2" ? saved : dynamic) };
  vi.stubGlobal("performance", { getEntriesByType: () => [
    { name: location.origin + style }, { name: location.origin + timeline },
    { name: "https://unrelated.invalid/assets/other.js" }, { name: root + "api/private.js" },
  ] });
  const source = { type: "window", id: "upgraded", url: root + "#/welcome" };
  let message!: (event: { source: typeof source; data: unknown; waitUntil(work: Promise<void>): void }) => void;
  let handle!: (event: { request: Request; respondWith(response: Promise<Response>): void }) => void;
  const self = {
    location: { origin: location.origin },
    addEventListener(type: string, listener: typeof message | typeof handle) {
      if (type === "message") message = listener as typeof message;
      if (type === "fetch") handle = listener as typeof handle;
    },
  };
  const fetch = vi.fn().mockRejectedValue(new Error("offline"));
  runInNewContext(workerSource, { self, caches, fetch, URL, Response, setTimeout, clearTimeout });
  const work: Promise<void>[] = [];
  const postMessage = vi.fn((data: unknown) => message({ source, data, waitUntil: task => work.push(task) }));
  const run = () => {
    adoptLegacyShell([{ name: location.origin + timeline } as PerformanceEntry], { postMessage } as unknown as ServiceWorker);
    return Promise.all(work);
  };
  function navigate() {
    const request = new Request(root);
    Object.defineProperty(request, "mode", { value: "navigate" });
    let result!: Promise<Response>;
    handle({ request, respondWith: response => { result = response; } });
    return result.then(response => response.text());
  }
  return { run, keys, put, shell, dynamic, assets, navigate, postMessage, source, fetch, work };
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
  it("keeps the repair alive and serializes only the matching asset paths", async () => {
    const { run, postMessage, work, put } = setup();
    const task = run();
    expect(postMessage).toHaveBeenCalledWith({
      type: "ADOPT_LEGACY_SHELL", payload: { entry, assets: [entry, timeline, style] },
    });
    expect(work).toHaveLength(1);
    await task;
    expect(put).toHaveBeenCalledOnce();
  });

  it("waits for a pending write on immediate offline navigation, while online visits stay responsive", async () => {
    const { run, keys, assets, navigate, fetch } = setup();
    keys.mockResolvedValueOnce(assets.slice(0, 1));
    const task = run();
    fetch.mockResolvedValueOnce(new Response("online"));
    await expect(navigate()).resolves.toBe("online");
    const offline = navigate();
    await vi.advanceTimersByTimeAsync(300);
    await task;
    await expect(offline).resolves.toContain(entry);
  });

  it("bounds the offline wait when a dependency never reaches the cache", async () => {
    const { run, keys, assets, navigate, put } = setup();
    keys.mockResolvedValue(assets.slice(0, 1));
    const task = run();
    const offline = navigate();
    await vi.advanceTimersByTimeAsync(1550);
    await expect(offline).resolves.toBe("working version");
    await vi.runAllTimersAsync();
    await task;
    expect(put).not.toHaveBeenCalled();
  });

  it("uses the previous editor when storage rejects the repair", async () => {
    const { put, run, navigate } = setup();
    put.mockRejectedValue(new Error("quota exceeded"));
    const repair = run();
    const offline = navigate();
    await repair;
    await expect(offline).resolves.toBe("working version");
  });

  it("ignores untrusted sources, foreign URLs, missing entry points and excessive lists", async () => {
    const { source, postMessage, work, keys, run } = setup();
    const send = (assets: string[]) => postMessage({ type: "ADOPT_LEGACY_SHELL", payload: { entry, assets } });
    send([entry, "https://unrelated.invalid/assets/other.js"]);
    send([entry, "/api/private.js"]);
    send([timeline, style]);
    send(Array(4097).fill(entry));
    source.url = root + "?private=1";
    await run();
    expect(keys).not.toHaveBeenCalled();
    expect(work).toHaveLength(0);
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
