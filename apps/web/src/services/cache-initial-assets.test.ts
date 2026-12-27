import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerServiceWorker } from "./service-worker";

function resource(path: string, startTime = 5, workerStart = 0) {
  return {
    name: new URL(path, location.origin).href,
    startTime, workerStart, entryType: "resource", initiatorType: "other",
  } as PerformanceResourceTiming;
}

function setup(controlled = false) {
  vi.stubEnv("VITE_ENABLE_SW", "1");
  const worker = Object.assign(new EventTarget(), {
    controller: controlled ? {} : null,
    register: vi.fn().mockResolvedValue(new EventTarget()),
  });
  vi.stubGlobal("navigator", { serviceWorker: worker });
  const cancel = vi.fn();
  const fetchAsset = vi.fn().mockResolvedValue({ body: { cancel } });
  vi.stubGlobal("fetch", fetchAsset);
  const initial: PerformanceResourceTiming[] = [];
  vi.stubGlobal("performance", { now: () => 50, getEntriesByType: () => initial });
  const disconnect = vi.fn();
  let notify: (entries: PerformanceResourceTiming[]) => void;
  vi.stubGlobal("PerformanceObserver", class {
    constructor(fn: (list: Pick<PerformanceObserverEntryList, "getEntries">) => void) {
      notify = (entries) => fn({ getEntries: () => entries });
    }
    observe = vi.fn();
    disconnect = disconnect;
  });
  function claim() {
    worker.controller = {};
    worker.dispatchEvent(new Event("controllerchange"));
  }
  return { worker, initial, fetchAsset, cancel, claim, disconnect,
    finish: (...entries: PerformanceResourceTiming[]) => notify(entries) };
}

async function registerLegacyUpgrade() {
  const result = registerServiceWorker();
  await vi.advanceTimersByTimeAsync(200);
  return result;
}

describe("caching the first visit", () => {
  beforeEach(() => { vi.useFakeTimers(); });

  afterEach(() => {
    document.head.querySelectorAll('link[rel="prefetch"]').forEach((link) => link.remove());
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["waiting", "installing"] as const)("activates the expected upgrade when registration is already %s", async stage => {
    const { worker } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    const active = { scriptURL: location.origin + "/sw.js", postMessage: vi.fn() };
    const next = Object.assign(new EventTarget(), {
      scriptURL: location.origin + "/sw.js?v=81e4f07af2351234",
      state: stage === "waiting" ? "installed" : "installing",
      postMessage: vi.fn(),
    });
    const registration = Object.assign(new EventTarget(), {
      active,
      waiting: stage === "waiting" ? next : null,
      installing: stage === "installing" ? next : null,
    });
    worker.controller = active;
    worker.register.mockResolvedValueOnce(registration);
    await registerLegacyUpgrade();
    if (stage === "installing") {
      expect(next.postMessage).not.toHaveBeenCalled();
      registration.installing = null;
      registration.waiting = next;
      next.state = "installed";
      next.dispatchEvent(new Event("statechange"));
    }
    expect(next.postMessage).toHaveBeenCalledOnce();
    expect(next.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(active.postMessage).not.toHaveBeenCalled();
  });

  it.each(["same", "replaced", "finished", "different"] as const)(
    "checks the installing worker again after the last startup requests (%s)",
    async scenario => {
      const { worker, finish } = setup(true);
      vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
      const active = { scriptURL: location.origin + "/sw.js" };
      const update = Object.assign(new EventTarget(), {
        scriptURL: location.origin + "/sw.js?v=" + (scenario === "different" ? "newer" : "81e4f07af2351234"),
        state: "installing", postMessage: vi.fn(),
      });
      const registration = Object.assign(new EventTarget(), {
        active, installing: update as typeof update | null, waiting: null,
      });
      worker.controller = active;
      worker.register.mockResolvedValueOnce(registration);
      await registerLegacyUpgrade();
      await vi.advanceTimersByTimeAsync(150);
      finish(resource("/assets/late.js"));
      await vi.advanceTimersByTimeAsync(100);
      expect(update.postMessage).not.toHaveBeenCalled();
      if (scenario === "replaced") worker.controller = { scriptURL: location.origin + "/sw.js?v=newer" };
      if (scenario === "finished") registration.installing = null;
      await vi.advanceTimersByTimeAsync(500);
      if (scenario === "same") {
        expect(update.postMessage).toHaveBeenCalledOnce();
        expect(update.postMessage).toHaveBeenCalledWith({ type: "HANDOFF_READY" });
      } else {
        expect(update.postMessage).not.toHaveBeenCalled();
      }
    },
  );

  it("waits for the old controller's startup fetches but bounds the wait on a busy page", async () => {
    const { worker, finish } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    worker.controller = { scriptURL: location.origin + "/sw.js" };
    const pending = registerServiceWorker();
    for (let i = 0; i < 10; i++) {
      expect(worker.register).not.toHaveBeenCalled();
      finish(resource("/assets/initial-" + i + ".js"));
      await vi.advanceTimersByTimeAsync(200);
    }
    await pending;
    expect(worker.register).toHaveBeenCalledTimes(1);
  });

  it("does not replace a newer controller that arrived during startup", async () => {
    const { worker } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    worker.controller = { scriptURL: location.origin + "/sw.js" };
    const pending = registerServiceWorker();
    worker.controller = { scriptURL: location.origin + "/sw.js?v=another" };
    await vi.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toBeNull();
    expect(worker.register).not.toHaveBeenCalled();
  });

  it("reasserts a lost legacy upgrade once, without duplicating the regular update timer", async () => {
    const { worker } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    const active = { scriptURL: location.origin + "/sw.js" };
    const registration = Object.assign(new EventTarget(), { active, installing: null, waiting: null });
    worker.controller = active;
    worker.register.mockResolvedValue(registration);
    await registerLegacyUpgrade();
    expect(worker.register).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(worker.register).toHaveBeenCalledTimes(2);
    expect(worker.register).toHaveBeenLastCalledWith("/sw.js?v=81e4f07af2351234", { scope: "/" });
  });

  it.each(["active", "installing", "waiting"] as const)("never supersedes a different %s release", async stage => {
    const { worker } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    const active = { scriptURL: location.origin + "/sw.js" };
    const newer = Object.assign(new EventTarget(), {
      scriptURL: location.origin + "/sw.js?v=another", state: "installed", postMessage: vi.fn(),
    });
    worker.controller = active;
    worker.register.mockResolvedValue(Object.assign(new EventTarget(), { active, [stage]: newer }));
    await registerLegacyUpgrade();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(worker.register).toHaveBeenCalledTimes(1);
    expect(newer.postMessage).not.toHaveBeenCalled();
  });

  it("leaves a different release's waiting worker alone", async () => {
    const { worker } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    const waiting = Object.assign(new EventTarget(), {
      scriptURL: location.origin + "/sw.js?v=another", state: "installed", postMessage: vi.fn(),
    });
    const registration = Object.assign(new EventTarget(), { waiting });
    worker.register.mockResolvedValueOnce(registration);
    await expect(registerServiceWorker()).resolves.toBe(registration);
    expect(waiting.postMessage).not.toHaveBeenCalled();
  });

  it("does not install browser cache handlers in a desktop build before the bridge is ready", async () => {
    const { worker } = setup();
    vi.stubEnv("OPENREEL_DESKTOP_BUILD", "1");
    const add = vi.spyOn(worker, "addEventListener");
    expect(await registerServiceWorker()).toBeNull();
    expect(worker.register).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("matches the original module and font request modes without running the scripts", async () => {
    const { initial, fetchAsset, claim } = setup();
    vi.spyOn(DOMTokenList.prototype, "supports").mockImplementation((rel) => rel === "prefetch");
    const files = ["/assets/main.js", "/fonts/fonts.css", "/assets/ui.css", "/fonts/text.woff2"];
    initial.push(...files.map((file) => resource(file)));
    await registerServiceWorker();
    claim();
    const links = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'));
    expect(links.map((link) => link.href)).toEqual(files.map((file) => location.origin + file));
    expect(links.map((link) => link.crossOrigin)).toEqual(["anonymous", null, "anonymous", "anonymous"]);
    links.forEach((link) => link.dispatchEvent(new Event("load")));
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchAsset).not.toHaveBeenCalled();
    expect(document.head.querySelector('link[rel="prefetch"]')).toBeNull();
  });

  it("falls back to fetch for rejected or ignored hints without delaying each remaining batch", async () => {
    const { initial, fetchAsset, claim } = setup();
    vi.spyOn(DOMTokenList.prototype, "supports").mockReturnValue(true);
    for (let i = 0; i < 10; i++) initial.push(resource("/assets/" + i + ".js"));
    await registerServiceWorker();
    claim();
    const links = document.head.querySelectorAll('link[rel="prefetch"]');
    expect(links).toHaveLength(4);
    links[0].dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchAsset).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetchAsset).toHaveBeenCalledTimes(10);
    expect(new Set(fetchAsset.mock.calls.map(([url]) => url))).toHaveLength(10);
    expect(document.head.querySelector('link[rel="prefetch"]')).toBeNull();
  });

  it("replays each early module, preload, stylesheet and font once after control", async () => {
    const { initial, fetchAsset, cancel, claim } = setup();
    const assets = ["/assets/main-Yz3.js", "/assets/react-2.js", "/assets/ui.css",
      "/fonts/google-fonts.css", "/fonts/Inter.woff2"];
    initial.push(...assets.map((path) => resource(path)), resource(assets[0]));
    await registerServiceWorker();
    expect(fetchAsset).not.toHaveBeenCalled();
    claim();
    claim();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchAsset.mock.calls).toEqual(assets.map((path) => [
      location.origin + path, { cache: "force-cache", mode: "same-origin", priority: "low" },
    ]));
    expect(cancel).toHaveBeenCalledTimes(assets.length);
  });

  it("only backfills public static files that missed the worker", async () => {
    const { initial, fetchAsset, claim } = setup();
    initial.push(
      resource("https://example.invalid/assets/main.js"), resource("/api/private.js"),
      resource("/assets/clip.mp4"), resource("/assets/main.js?token=example"),
      resource("/assets/files/project.js"), resource("/assets/controlled.js", 11, 12),
      resource("/assets/future.js", 65), resource("/fonts/demo.wav"),
    );
    await registerServiceWorker();
    claim();
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("catches a module that was in flight as the worker took control", async () => {
    const { finish, fetchAsset, claim, disconnect } = setup();
    await registerServiceWorker();
    claim();
    const delayed = resource("/assets/late.js", 45);
    finish(delayed, resource("/assets/after.js", 55));
    finish(delayed);
    expect(fetchAsset).toHaveBeenCalledTimes(1);
    expect(fetchAsset.mock.calls[0][0]).toBe(delayed.name);
    vi.advanceTimersByTime(15_000);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("does no extra work on repeat visits or worker updates", async () => {
    const { initial, fetchAsset, claim } = setup(true);
    initial.push(resource("/assets/main.js"));
    await registerServiceWorker();
    claim();
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("registers a changed worker at the same scope without replaying a controlled visit", async () => {
    const { worker, fetchAsset, initial, claim } = setup(true);
    initial.push(resource("/assets/main.js"));
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    await registerServiceWorker();
    expect(worker.register).toHaveBeenCalledWith("/sw.js?v=81e4f07af2351234", { scope: "/" });
    claim();
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("repairs only public modules missing after a controlled worker handoff", async () => {
    const { worker, initial, fetchAsset, finish } = setup(true);
    const before = location.origin + "/sw.js";
    const after = before + "?v=81e4f07af2351234";
    const script = "/assets/EditorInterface-1ab23cd4.js";
    const css = "/assets/Styles-bab3cf41.css";
    const kept = "/assets/kept-aabbccdd.js";
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    const keys = vi.fn().mockResolvedValue([{ url: location.origin + kept }]);
    vi.stubGlobal("caches", { open: vi.fn().mockResolvedValue({ keys }) });
    worker.controller = { scriptURL: before };
    initial.push(resource(script, 4, 5), resource(kept, 7, 9), resource("/private/data.json", 12, 14));
    await registerLegacyUpgrade();
    expect(fetchAsset).not.toHaveBeenCalled();
    worker.controller = { scriptURL: after };
    worker.dispatchEvent(new Event("controllerchange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(fetchAsset).toHaveBeenCalledWith(location.origin + script, { mode: "same-origin", cache: "force-cache", priority: "low" });
    finish(resource(css, 32, 34), resource(script, 4, 5), resource("/assets/new.js", 51, 52), resource("/assets/no.js?secret=1", 23, 24));
    await vi.advanceTimersByTimeAsync(50);
    expect(keys).toHaveBeenCalledOnce();
    expect(fetchAsset.mock.calls.map(r => r[0])).toEqual([location.origin + script, location.origin + css]);
  });

  it("leaves ordinary controlled starts alone and tolerates unavailable cache storage", async () => {
    const { worker, initial, fetchAsset } = setup(true);
    vi.stubEnv("OPENREEL_SW_REVISION", "81e4f07af2351234");
    const open = vi.fn().mockRejectedValue(new Error("Private storage unavailable"));
    vi.stubGlobal("caches", { open });
    const expected = { scriptURL: location.origin + "/sw.js?v=81e4f07af2351234" };
    worker.controller = expected;
    initial.push(resource("/assets/editor.js", 3, 4));
    await registerServiceWorker();
    worker.dispatchEvent(new Event("controllerchange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(open).not.toHaveBeenCalled();
    worker.controller = { scriptURL: location.origin + "/sw.js" };
    await registerLegacyUpgrade();
    worker.controller = expected;
    worker.dispatchEvent(new Event("controllerchange"));
    await vi.advanceTimersByTimeAsync(50);
    expect(open).toHaveBeenCalledOnce();
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("bounds requests across batches and keeps draining after a failed request", async () => {
    const { initial, fetchAsset, claim, finish } = setup();
    let active = 0;
    let peak = 0;
    fetchAsset.mockImplementation(async (url: string) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      if (url.endsWith("1.js")) throw new TypeError("offline");
      return new Response(null);
    });
    for (let i = 0; i < 16; i++) initial.push(resource("/assets/" + i + ".js"));
    await registerServiceWorker();
    claim();
    finish(resource("/assets/late.js"));
    expect(fetchAsset).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(30);
    expect(peak).toBe(4);
    expect(fetchAsset).toHaveBeenCalledTimes(17);
    expect(active).toBe(0);
  });

  it("leaves a failed registration usable and removes the pending listener", async () => {
    const { initial, fetchAsset, claim, worker } = setup();
    initial.push(resource("/assets/main.js"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    worker.register.mockRejectedValueOnce(new Error("storage disabled"));
    expect(await registerServiceWorker()).toBeNull();
    claim();
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("handles connection loss or a missing resource observer without blocking", async () => {
    const { initial, fetchAsset, claim } = setup();
    vi.stubGlobal("PerformanceObserver", undefined);
    initial.push(resource("/assets/main.js"));
    fetchAsset.mockRejectedValueOnce(new TypeError("offline"));
    await registerServiceWorker();
    claim();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchAsset).toHaveBeenCalledOnce();
  });
});

describe("handing off a versioned editor shell", () => {
  const version = "81e4f07af2351234";
  const entry = "/assets/index-f5ad2d65.js";

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv("OPENREEL_SW_REVISION", version);
    const script = document.createElement("script");
    script.dataset.openreelEntry = "";
    script.setAttribute("src", entry);
    document.head.appendChild(script);
  });

  afterEach(() => {
    document.querySelector("script[data-openreel-entry]")?.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function startUpgrade() {
    const { worker } = setup(true);
    worker.controller = { scriptURL: location.origin + "/sw.js?v=aaaaaaaaaaaaaaaa", postMessage: vi.fn() };
    const match = vi.fn();
    vi.stubGlobal("caches", { match });
    const { confirmEditorStartup } = await import("./cache-initial-assets");
    const { registerServiceWorker: start } = await import("./service-worker");
    const registration = start();
    return { worker, match, confirmEditorStartup, registration };
  }

  it("leaves the old controller in charge until the new entry is saved", async () => {
    const { worker, match, confirmEditorStartup, registration } = await startUpgrade();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(match).not.toHaveBeenCalled();
    expect(worker.register).not.toHaveBeenCalled();
    match.mockResolvedValueOnce(new Response("<title>old</title>"))
      .mockResolvedValueOnce(new Response(`<script data-openreel-entry src="${entry}"></script>`));
    confirmEditorStartup();
    await vi.advanceTimersByTimeAsync(200);
    expect(worker.register).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await registration;
    expect(match).toHaveBeenCalledTimes(2);
    expect(match).toHaveBeenCalledWith("/", { cacheName: "openreel-static-v2" });
    expect(worker.register).toHaveBeenCalledWith("/sw.js?v=" + version, { scope: "/" });
  });

  it.each(["unfinished", "blocked", "unavailable"] as const)("bounds the wait when startup is %s", async reason => {
    const { worker, match, confirmEditorStartup, registration } = await startUpgrade();
    if (reason === "blocked") match.mockReturnValue(new Promise(() => {}));
    if (reason === "unavailable") match.mockRejectedValue(new Error("storage disabled"));
    if (reason !== "unfinished") confirmEditorStartup();
    await vi.advanceTimersByTimeAsync(15_000);
    await registration;
    expect(worker.register).toHaveBeenCalledTimes(1);
    expect(match).toHaveBeenCalledTimes(reason === "unfinished" ? 0 : 1);
  });

  it("does not replace a third version that won the race", async () => {
    const { worker, registration } = await startUpgrade();
    worker.controller = { scriptURL: location.origin + "/sw.js?v=bbbbbbbbbbbbbbbb" };
    worker.dispatchEvent(new Event("controllerchange"));
    await vi.advanceTimersByTimeAsync(200);
    await expect(registration).resolves.toBeNull();
    expect(worker.register).not.toHaveBeenCalled();
  });
});
