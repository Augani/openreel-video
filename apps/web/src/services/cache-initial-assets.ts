import { adoptLegacyShell } from "./legacy-editor-shell";

let editorStarted = false;
let afterStartup: (() => void) | undefined;

export function confirmEditorStartup(): void {
  editorStarted = true;
  afterStartup?.();
  afterStartup = undefined;
  navigator.serviceWorker?.controller?.postMessage({ type: "EDITOR_READY" });
}

// A previous versioned worker owns the pending HTML for this navigation.
// Let it receive EDITOR_READY and commit the matching shell before replacing
// it. Only registration waits, never the editor. Cap this even if the editor
// failed to load or the browser never resolves a Cache Storage operation.
async function waitForSavedShell(owner: ServiceWorker): Promise<void> {
  if (location.search || !["/", "/index.html"].includes(location.pathname)) return;
  const entry = document.querySelector("script[data-openreel-entry]")?.getAttribute("src");
  if (!entry || !/^\/assets\/index-[\w-]+\.js$/.test(entry)) return;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function check() {
    let reads = 0;
    while (!stopped && navigator.serviceWorker.controller === owner) {
      if (editorStarted) {
        const saved = await caches.match("/", { cacheName: "openreel-static-v2" });
        if ((await saved?.text())?.includes(`src="${entry}"`)) return;
        if (++reads >= 10) return;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  try {
    await Promise.race([
      check(),
      new Promise(resolve => { timer = setTimeout(resolve, 15_000); }),
    ]);
  } catch {
    // Registration still works if the browser denies access to storage.
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
}

/**
 * A replaced worker can deliver a response and stop before saving it. Collect
 * the old worker's resource timings during registration, including entries
 * that would otherwise fall outside the browser's resource timing buffer.
 */
export function watchInitialAssets(script: string): {
  stop: () => void;
  waitForQuiet?: () => Promise<void>;
  prepareHandoff?: (registration: ServiceWorkerRegistration) => void;
} {
  const workers = navigator.serviceWorker;
  const expected = new URL(script, location.origin).href;
  const owner = workers.controller;
  let prior = owner;
  if (prior?.scriptURL === expected) return { stop: () => {} };

  const early: PerformanceEntry[] = [];
  let observer: PerformanceObserver | undefined;
  if (prior?.scriptURL && typeof PerformanceObserver !== "undefined") {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (early.length < 2048) early.push(entry);
      }
    });
    observer.observe({ entryTypes: ["resource"] });
    setTimeout(() => observer?.disconnect(), 30_000);
  }
  const stop = () => {
    workers.removeEventListener("controllerchange", changed);
    observer?.disconnect();
  };
  function changed() {
    const next = workers.controller;
    if (!next) return;
    if (!prior) cacheInitialAssets();
    else if (prior.scriptURL && prior.scriptURL !== expected && next.scriptURL === expected) {
      cacheInitialAssets(early);
      if (prior.scriptURL === location.origin + "/sw.js") {
        const repair = () => {
          if (workers.controller !== next) return;
          try {
            adoptLegacyShell(early, next);
          } catch { /* A closed controller must not prevent editing. */ }
        };
        if (editorStarted) repair();
        else afterStartup = repair;
      }
    }
    prior = next;
    if (!next.scriptURL || next.scriptURL === expected) stop();
  }
  workers.addEventListener("controllerchange", changed);
  // Switching controllers in the middle of the old worker's initial fetch
  // burst can leave the replacement installed but waiting. Reuse the timing
  // observer. Never delay the editor, and cap the wait on busy pages.
  async function waitForQuiet() {
    for (let n = 0; n < 10; n++) {
      const count = early.length;
      await new Promise(resolve => setTimeout(resolve, 200));
      if (early.length === count) return;
    }
  }
  // Registration can be slow enough for the next group of imports to start.
  // Tell only our own replacement when it is safe to retire this controller.
  function prepareHandoff(registration: ServiceWorkerRegistration) {
    const next = registration.installing;
    if (!owner || !next || next.scriptURL !== expected) return;
    void waitForQuiet().then(() => {
      if (workers.controller !== owner || registration.installing !== next ||
          next.state !== "installing") return;
      next.postMessage({ type: "HANDOFF_READY" });
    }).catch(() => {
      // The worker also has a deadline if this page closes or loses control.
    });
  }
  return {
    stop, prepareHandoff,
    waitForQuiet: owner?.scriptURL?.startsWith(location.origin + "/sw.js?v=")
      ? () => waitForSavedShell(owner) : waitForQuiet,
  };
}

async function savedAssetURLs(): Promise<Set<string> | null> {
  try {
    const cache = await caches.open("openreel-dynamic-v2");
    return new Set((await cache.keys()).map(request => request.url));
  } catch {
    // Storage is disabled. Replaying requests would only spend bandwidth.
    return null;
  }
}

/**
 * The first page starts loading before the worker can take control. Replay only
 * those static requests through the worker so a later offline launch doesn't
 * depend on the browser's temporary HTTP cache. The worker owns Cache Storage.
 */
function cacheInitialAssets(handoff?: PerformanceEntry[]): void {
  if (!navigator.serviceWorker.controller || !performance.getEntriesByType) return;

  const claimedAt = performance.now();
  const stored = handoff ? savedAssetURLs() : undefined;
  const requested = new Set<string>();
  const pending: string[] = [];
  let active = 0;
  let canPrefetch = !handoff && document.createElement("link").relList.supports?.("prefetch");

  // Vite modules, generated stylesheets and fonts send Origin. A plain fetch
  // can miss their HTTP cache entries on servers with Vary: Origin. Request
  // the same variant without evaluating a module or applying a style twice.
  function prefetch(name: string): Promise<boolean> {
    return new Promise((resolve) => {
      const link = document.createElement("link");
      link.rel = "prefetch";
      link.as = "fetch";
      link.fetchPriority = "low";
      // Static font stylesheets in index.html have no crossorigin attribute.
      if (!name.startsWith(location.origin + "/fonts/") || !name.endsWith(".css")) {
        link.crossOrigin = "anonymous";
      }
      link.href = name;
      // Browsers can ignore a hint altogether. Fall back once for the batch.
      const timer = setTimeout(() => {
        canPrefetch = false;
        finish(false);
      }, 2500);
      function finish(ok: boolean) {
        clearTimeout(timer);
        link.remove();
        resolve(ok);
      }
      link.onload = () => finish(true);
      link.onerror = () => finish(false);
      document.head.append(link);
    });
  }

  // A slow installation can miss the entire editor preload. Leave network
  // capacity for the user's next interaction, even with HTTP caching disabled.
  async function drain() {
    active++;
    const saved = stored && await stored;
    while (pending.length) {
      const name = pending.shift()!;
      if (stored && (!saved || saved.has(name))) continue;
      try {
        if (canPrefetch && await prefetch(name)) continue;
        const response = await fetch(name, {
          mode: "same-origin", cache: "force-cache", priority: "low",
        });
        // The worker clones the response for storage. The page already has a copy.
        await response.body?.cancel();
      } catch {
        // One missing resource must not block the remaining assets.
      }
    }
    active--;
  }

  function replay(entries: PerformanceEntry[]) {
    for (const entry of entries) {
      // modulepreload can be reported as "other". Match the actual file instead.
      const { name, startTime, workerStart } = entry as PerformanceResourceTiming;
      if (startTime >= claimedAt || (!handoff && workerStart > 0) || requested.has(name)) continue;
      if (!name.startsWith(location.origin + "/")) continue;
      const path = name.slice(location.origin.length);
      if (!/^\/(?:assets\/[\w.-]+\.(?:js|css)|fonts\/[\w.-]+\.(?:css|woff2?))$/.test(path)) continue;

      requested.add(name);
      pending.push(name);
    }
    while (active < 4 && pending.length) void drain();
  }

  // A module can start before control and finish afterwards on a slow link.
  if (typeof PerformanceObserver !== "undefined") {
    const observer = new PerformanceObserver((list) => replay(list.getEntries()));
    observer.observe({ entryTypes: ["resource"] });
    setTimeout(() => observer.disconnect(), 15_000);
  }
  replay(performance.getEntriesByType("resource"));
  if (handoff) replay(handoff);
}
