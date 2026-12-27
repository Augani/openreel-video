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
  resultingClientId?: string;
  clientId?: string;
  respondWith: (result: Promise<Response | undefined>) => void;
  waitUntil: (work: Promise<unknown>) => void;
};

describe("activating a replacement while the old worker is fetching modules", () => {
  it.each(["fresh", "legacy", "ready", "closed"] as const)("handles a %s window", async mode => {
    vi.useFakeTimers();
    try {
      const skipWaiting = vi.fn();
      const cache = { match: async () => new Response("shell"), add: vi.fn().mockResolvedValue(undefined) };
      const listeners: Record<string, (event: Partial<FetchEvent> & { data?: { type: string } }) => void> = {};
      const self = {
        registration: { active: mode === "fresh" ? null : {} },
        location: new URL(mode === "legacy" ? "/sw.js" : "/sw.js?v=1234", origin),
        addEventListener(type: string, listener: typeof listeners[string]) { listeners[type] = listener; },
        skipWaiting,
      };
      runInNewContext(source, { self, caches: { open: async () => cache }, URL, setTimeout, clearTimeout });
      let installing!: Promise<unknown>;
      listeners.install({ waitUntil: p => { installing = p; } });
      await vi.advanceTimersByTimeAsync(0);
      expect(cache.add).toHaveBeenCalledWith("/manifest.json");
      if (mode === "ready" || mode === "closed") {
        expect(skipWaiting).not.toHaveBeenCalled();
        if (mode === "ready") {
          listeners.message({ data: { type: "HANDOFF_READY" } });
          await vi.advanceTimersByTimeAsync(0);
        } else {
          await vi.advanceTimersByTimeAsync(3000);
        }
      }
      expect(skipWaiting).toHaveBeenCalledOnce();
      await installing;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

function loadWorker(
  url = "/assets/main.js",
  {
    header = origin, vary = "Origin", online = false, full = false,
    cache = "default" as Request["cache"], destination = "", authenticated = false, lookup = "hit",
    cachedType = "", networkType = "", fallbackType = "",
  } = {},
) {
  const mime = url.endsWith(".css") ? "text/css" : "application/javascript";
  const saved = new Response("module", { headers: { Vary: vary, "Content-Type": cachedType || fallbackType || mime } });
  const match = vi.fn().mockResolvedValue(saved);
  const put = vi.fn(async () => {
    if (full) throw new Error("quota exceeded");
  });
  const caches = {
    match: vi.fn().mockResolvedValue(cachedType ? saved : undefined),
    open: vi.fn().mockResolvedValue({ match, put }),
  };
  const fetch = vi.fn(async (_input: Request, options?: { cache?: string }) => {
    if (options?.cache === "only-if-cached") {
      if (lookup === "miss") return new Response(null, { status: 504 });
      if (lookup === "unsupported") throw new TypeError("unsupported cache mode");
      return new Response("cached module", { headers: { "Content-Type": lookup === "html" ? "text/html" : mime } });
    }
    if (!online) throw new Error("offline");
    return new Response("network", { headers: { "Content-Type": networkType || mime } });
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
    cache,
    headers: header ? { Origin: header } : {},
  });
  if (destination) Object.defineProperty(request, "destination", { value: destination });
  if (authenticated) request.headers.set("Authorization", "test");
  let result!: Promise<Response | undefined>;
  const background: Promise<unknown>[] = [];
  handle({
    request,
    respondWith: (response) => { result = response; },
    waitUntil: (work) => { background.push(work); },
  });
  return { request, result, saved, match, put, background, fetch };
}

describe("editor upgrades while the service worker stays installed", () => {
  function navigationCache() {
    const saved = new Map([
      ["/", "old editor"],
      ["/index.html", "old editor"],
    ]);
    const key = (request: Request | string) =>
      typeof request === "string" ? request : new URL(request.url).pathname;
    const match = async (request: Request | string) => {
      const body = saved.get(key(request));
      return body && new Response(body);
    };
    const put = vi.fn(async (request: Request | string, response: Response) => {
      saved.set(key(request), await response.text());
    });
    const caches = { match, open: async () => ({ match, put }) };
    let handle!: (event: FetchEvent) => void;
    let message!: (event: { source: { id: string }; data: { type: string }; waitUntil: FetchEvent["waitUntil"] }) => void;
    const self = {
      location: { origin },
      addEventListener(type: string, listener: typeof handle | typeof message) {
        if (type === "fetch") handle = listener as typeof handle;
        if (type === "message") message = listener as typeof message;
      },
    };
    const fetch = vi.fn(async (): Promise<Response> => { throw new Error("offline"); });
    runInNewContext(source, { self, caches, fetch, URL, Response });
    async function navigate(path = "/", network?: Response, resultingClientId?: string) {
      if (network) fetch.mockResolvedValueOnce(network);
      const request = new Request(new URL(path, origin));
      Object.defineProperty(request, "mode", { value: "navigate" });
      const background: Promise<unknown>[] = [];
      let result!: Promise<Response | undefined>;
      handle({
        request, resultingClientId,
        respondWith: (response) => { result = response; },
        waitUntil: (work) => { background.push(work); },
      });
      const response = await result;
      await Promise.all(background);
      return response?.text();
    }
    async function ready(id: string) {
      const background: Promise<unknown>[] = [];
      message({
        source: { id }, data: { type: "EDITOR_READY" },
        waitUntil: work => { background.push(work); },
      });
      await Promise.all(background);
    }
    async function fetchScript(clientId: string, cacheControl = "public", pending?: Promise<Response>) {
      const request = new Request(origin + "/assets/EditorInterface-12345678.js");
      Object.defineProperty(request, "destination", { value: "script" });
      if (pending) fetch.mockImplementationOnce(() => pending);
      else fetch.mockResolvedValueOnce(new Response("editor", {
        headers: { "Content-Type": "application/javascript", "Cache-Control": cacheControl },
      }));
      let result!: Promise<Response | undefined>;
      handle({ request, clientId, respondWith: work => { result = work; }, waitUntil: () => {} });
      return (await result)?.text();
    }
    return { navigate, put, ready, fetchScript };
  }

  it("keeps the working shell until the navigation that received the update starts", async () => {
    const { navigate, put, ready } = navigationCache();
    const html = () => new Response("new editor", { headers: { "Content-Type": "text/html" } });
    await expect(navigate("/", html(), "tab-a")).resolves.toBe("new editor");
    await ready("tab-b");
    expect(put).not.toHaveBeenCalled();
    await expect(navigate()).resolves.toBe("old editor");
    await ready("tab-a");
    await ready("tab-a");
    expect(put).toHaveBeenCalledOnce();
    await expect(navigate("/index.html")).resolves.toBe("new editor");
  });

  it.each(["html", "offline", "late write", "success"])(
    "checks requests already in flight when the editor signals ready (%s)", async outcome => {
      const { navigate, ready, fetchScript, put } = navigationCache();
      await navigate("/", new Response("new editor", { headers: { "Content-Type": "text/html" } }), "tab");
      let respond!: (response: Response) => void;
      let abort!: (reason: Error) => void;
      const pending = new Promise<Response>((resolve, reject) => { respond = resolve; abort = reject; });
      const script = fetchScript("tab", "public", pending);
      const confirming = ready("tab");
      // A second bundle may finish evaluating before this module arrives.
      await new Promise(resolve => setTimeout(resolve, 0));
      const before = await navigate();
      if (outcome === "offline") {
        abort(new Error("offline"));
        await expect(script).rejects.toThrow("offline");
      } else {
        if (outcome === "late write") put.mockRejectedValueOnce(new Error("quota exceeded"));
        const type = outcome === "html" ? "text/html" : "application/javascript";
        respond(new Response("editor", { headers: { "Content-Type": type } }));
        await expect(script).resolves.toBe("editor");
      }
      await confirming;
      expect(before).toBe("old editor");
      await expect(navigate()).resolves.toBe(outcome === "success" ? "new editor" : "old editor");
    },
  );

  it("serves the editor immediately but waits for pending module writes to promote the offline shell", async () => {
    const { navigate, ready, fetchScript, put } = navigationCache();
    await navigate("/", new Response("new editor", { headers: { "Content-Type": "text/html" } }), "tab");
    let finish!: () => void;
    put.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    expect(await fetchScript("tab")).toBe("editor");
    const confirming = ready("tab");
    await expect(navigate()).resolves.toBe("old editor");
    expect(put).toHaveBeenCalledOnce();
    finish();
    await confirming;
    await expect(navigate()).resolves.toBe("new editor");
  });

  it.each(["quota", "private", "no-store"])("keeps the working shell when a module cannot be saved (%s)", async reason => {
    const { navigate, ready, fetchScript, put } = navigationCache();
    await navigate("/", new Response("new editor", { headers: { "Content-Type": "text/html" } }), "tab");
    if (reason === "quota") put.mockRejectedValueOnce(new Error("quota exceeded"));
    expect(await fetchScript("tab", reason)).toBe("editor");
    await ready("tab");
    await expect(navigate()).resolves.toBe("old editor");
  });

  it("does not roll the saved page back when an older tab finishes late", async () => {
    const { navigate, ready } = navigationCache();
    const html = (name: string) => new Response(name, { headers: { "Content-Type": "text/html" } });
    await navigate("/index.html", html("first shell"), "a");
    await navigate("/", html("second shell"), "b");
    await ready("b");
    await ready("a");
    await expect(navigate()).resolves.toBe("second shell");
  });

  it("opens the last successful editor offline, including SPA fallbacks", async () => {
    const { navigate } = navigationCache();
    await navigate("/", new Response("current editor", { headers: { "Content-Type": "text/html; charset=utf-8" } }));
    await expect(navigate("/", new Response("maintenance", { status: 503 }))).resolves.toBe("maintenance");
    for (const url of ["/", "/index.html", "/project/missing"]) {
      await expect(navigate(url)).resolves.toBe("current editor");
    }
  });

  it("never replaces the working editor with private or non-HTML content", async () => {
    const { navigate } = navigationCache();
    await navigate("/", new Response("private", { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }));
    await navigate("/", new Response("not an editor"));
    await expect(navigate()).resolves.toBe("old editor");
  });

  it("still serves the online editor if a cache write fails", async () => {
    const { navigate, put } = navigationCache();
    put.mockRejectedValueOnce(new Error("quota exceeded"));
    await expect(navigate("/", new Response("current editor", { headers: { "Content-Type": "text/html" } }))).resolves.toBe("current editor");
    expect(put).toHaveBeenCalledOnce();
    await expect(navigate()).resolves.toBe("old editor");
  });
});

describe("build assets during a deployment", () => {
  const entry = "/assets/index-wsR2MUb9.js";
  const style = "/assets/index-YkZ9_FtD.css";

  it.each([entry, style])("never saves an HTML fallback for %s", async path => {
    const { result, background, put } = loadWorker(path, {
      destination: "script", networkType: "text/html; charset=utf-8", online: true,
    });
    expect((await result)?.headers.get("Content-Type")).toContain("text/html");
    await Promise.all(background);
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    [entry, "text/html", "text/javascript"],
    [entry, "text/plain", "application/javascript; charset=utf-8"],
    [style, "text/javascript", "text/css"],
  ])("replaces a bad cached %s response on the very first online request", async (path, cachedType, networkType) => {
    const { result, background, put, request, fetch } = loadWorker(path, {
      cachedType, networkType, online: true, destination: "script",
    });
    expect(await (await result)?.text()).toBe("network");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(request, { cache: "reload" });
    await Promise.all(background);
    expect(put).toHaveBeenCalledOnce();
  });

  it("rejects the wrong response from the HTTP cache before saving an initial module", async () => {
    const { result, background, put, request, fetch } = loadWorker(entry, {
      lookup: "html", online: true,
    });
    expect(await (await result)?.text()).toBe("network");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(request, { cache: "reload" });
    await Promise.all(background);
    expect(put).toHaveBeenCalledOnce();
  });

  it("does not replace valid code with an HTML response during a background refresh", async () => {
    const { result, background, put, saved } = loadWorker(entry, {
      cache: "reload", cachedType: "text/javascript", networkType: "text/html", online: true,
    });
    expect(await result).toBe(saved);
    await Promise.all(background);
    expect(put).not.toHaveBeenCalled();
  });

  it("does not reuse an HTML fallback for a missing offline Vary variant", async () => {
    const { result } = loadWorker(entry, { destination: "script", fallbackType: "text/html" });
    await expect(result).rejects.toThrow("offline");
  });
});

describe("first-visit service worker responses", () => {
  it.each([
    ["/assets/main-BF4_CX12.js", "application/javascript"],
    ["/assets/main-BF4_CX12.js", "text/javascript; charset=utf-8"],
    ["/assets/editor-5klM-KK2.css", "text/css"],
  ])("does not re-fetch an unchanged build asset on a warm visit to %s", async (path, cachedType) => {
    const { result, saved, fetch, background } = loadWorker(path, { cachedType, online: true });
    await expect(result).resolves.toBe(saved);
    expect(fetch).not.toHaveBeenCalled();
    expect(background).toHaveLength(0);
  });

  it.each([
    ["/assets/main.js", {}],
    ["/assets/main-qMPLaa98.js?rev=2", {}],
    ["/assets/main-qMPLaa98.js", { authenticated: true }],
    ["/assets/main-qMPLaa98.js", { cache: "reload" }],
    ["https://other.invalid/assets/main-qMPLaa98.js", {}],
  ] as const)("continues revalidating %s with %o", async (path, options) => {
    const { result, request, fetch, background } = loadWorker(path, {
      cachedType: "application/javascript", ...options, online: true,
    });
    await result;
    await Promise.all(background);
    expect(fetch).toHaveBeenCalledWith(request);
  });

  it.each(["/assets/main-BF4_CX12.js", "/assets/editor-5klM-KK2.css"])(
    "reuses the HTTP cache for a first-visit request for %s",
    async (path) => {
      const { result, request, fetch, background } = loadWorker(path, { online: true });
      expect(await (await result)?.text()).toBe("cached module");
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledWith(request, { mode: "same-origin", cache: "only-if-cached" });
      await Promise.all(background);
    },
  );

  it.each(["miss", "unsupported"])(
    "uses the original request when the HTTP cache reports %s",
    async (lookup) => {
      const { result, request, fetch, background, put } = loadWorker(
        "/assets/editor-YkZ9_FtD.js", { online: true, lookup },
      );
      expect(await (await result)?.text()).toBe("network");
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenNthCalledWith(2, request);
      await Promise.all(background);
      expect(put).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["/assets/main.js", {}],
    ["/assets/main-qMPLaa98.js?revision=1", {}],
    ["/assets/main-qMPLaa98.js", { cache: "reload" }],
    ["/assets/main-qMPLaa98.js", { cache: "no-store" }],
    ["/assets/main-qMPLaa98.js", { cache: "no-cache" }],
    ["/assets/main-qMPLaa98.js", { destination: "script" }],
    ["/assets/main-qMPLaa98.js", { authenticated: true }],
    ["/fonts/inter-qMPLaa98.css", {}],
    ["https://other.invalid/assets/main-qMPLaa98.js", {}],
  ] as const)("preserves the original fetch for %s with %o", async (path, options) => {
    const { result, request, fetch, background } = loadWorker(path, { ...options, online: true });
    await expect(result).resolves.toBeDefined();
    expect(fetch).toHaveBeenCalledWith(request);
    await Promise.all(background);
  });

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
