import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// Exercise the same classic worker that production registers. Avoid registering
// an actual worker for the shared jsdom origin.
const source = readFileSync(join(__dirname, "../../public/sw.js"), "utf8");
const origin = "https://editor.invalid";
type FetchEvent = {
  request: Request;
  respondWith: (result: Promise<Response | undefined>) => void;
  waitUntil: (work: Promise<unknown>) => void;
};

function loadWorker(
  url = "/assets/main.js",
  { header = origin, vary = "Origin", online = false, full = false } = {},
) {
  const saved = new Response("module", { headers: { Vary: vary } });
  const match = vi.fn().mockResolvedValue(saved);
  const put = vi.fn(async () => {
    if (full) throw new Error("quota exceeded");
  });
  const caches = {
    match: vi.fn().mockResolvedValue(undefined),
    open: vi.fn().mockResolvedValue({ match, put }),
  };
  const fetch = vi.fn(async () => {
    if (!online) throw new Error("offline");
    return new Response("network");
  });
  let handle!: (event: FetchEvent) => void;
  const self = {
    location: { origin },
    addEventListener: (type: string, listener: typeof handle) => {
      if (type === "fetch") handle = listener;
    },
  };
  runInNewContext(source, { self, caches, fetch, URL, Response });
  const request = new Request(new URL(url, origin).href, {
    headers: header ? { Origin: header } : {},
  });
  let result!: Promise<Response | undefined>;
  const background: Promise<unknown>[] = [];
  handle({
    request,
    respondWith: (response) => { result = response; },
    waitUntil: (work) => { background.push(work); },
  });
  return { request, result, saved, match, put, background };
}

describe("first-visit service worker responses", () => {
  it.each(["/assets/main.js", "/assets/ui.css", "/fonts/main.woff2"])(
    "recovers the same-origin copy of %s when offline",
    async (path) => {
      const { result, saved, match, request } = loadWorker(path, { vary: "ORIGIN" });
      await expect(result).resolves.toBe(saved);
      expect(match).toHaveBeenCalledWith(request.url);
    },
  );

  it.each([
    ["/assets/title.js", "https://other.invalid"],
    ["https://other.invalid/assets/main.js", origin],
    ["/assets/main.js", ""],
    ["/assets/folder/private.js", origin],
    ["/assets/image.png", origin],
  ])("keeps the request headers for %s with origin %s", async (path, header) => {
    const { result, match } = loadWorker(path, { header });
    await expect(result).rejects.toThrow("offline");
    expect(match).not.toHaveBeenCalled();
  });

  it("does not substitute a copy that varies on another header", async () => {
    const { result } = loadWorker(undefined, { vary: "Origin, Accept-Language" });
    await expect(result).rejects.toThrow("offline");
  });

  it.each([false, true])("keeps the worker alive for the write, full storage = %s", async (full) => {
    const { result, background, match, put } = loadWorker(undefined, { online: true, full });
    expect(await (await result)?.text()).toBe("network");
    expect(match).not.toHaveBeenCalled();
    expect(background).toHaveLength(1);
    await Promise.all(background);
    expect(put).toHaveBeenCalledOnce();
  });

  it("keeps the offline AI response outside the asset cache", async () => {
    const { result, match } = loadWorker("/api/chat");
    const response = await result;
    expect(response?.status).toBe(503);
    expect(await response?.json()).toMatchObject({ error: "AI_OFFLINE" });
    expect(match).not.toHaveBeenCalled();
  });
});
