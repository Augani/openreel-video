/**
 * The first page starts loading before the worker can take control. Replay only
 * those static requests through the worker so a later offline launch doesn't
 * depend on the browser's temporary HTTP cache. The worker owns Cache Storage.
 */
export function cacheInitialAssets(): void {
  if (!navigator.serviceWorker.controller || !performance.getEntriesByType) return;

  const claimedAt = performance.now();
  const requested = new Set<string>();
  const pending: string[] = [];
  let active = 0;
  let canPrefetch = document.createElement("link").relList.supports?.("prefetch");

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
    while (pending.length) {
      const name = pending.shift()!;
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
      if (startTime >= claimedAt || workerStart > 0 || requested.has(name)) continue;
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
}
