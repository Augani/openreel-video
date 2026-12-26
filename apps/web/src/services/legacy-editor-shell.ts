/**
 * Report the current entry and the scripts and styles needed by the running
 * editor. Only the replacement worker can finish checking them after a reload.
 */
export function adoptLegacyShell(early: PerformanceEntry[], controller: ServiceWorker): void {
  if (location.pathname !== "/" || location.search) return;
  const entry = document.querySelector<HTMLScriptElement>("script[data-openreel-entry]")?.src;
  if (!entry?.startsWith(location.origin + "/assets/index-")) return;
  const path = entry.slice(location.origin.length);
  if (!/^\/assets\/index-[\w-]+\.js$/.test(path)) return;
  const assets = new Set([path]);
  function add(url: string) {
    if (!url.startsWith(location.origin + "/assets/")) return;
    const name = url.slice(location.origin.length);
    if (/^\/assets\/[\w.-]+\.(?:css|js)$/.test(name)) assets.add(name);
  }
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"],link[rel="stylesheet"]')) add(link.href);
  for (const resource of [...early, ...performance.getEntriesByType("resource")]) add(resource.name);

  controller.postMessage({ type: "ADOPT_LEGACY_SHELL", payload: { entry: path, assets: [...assets] } });
}
