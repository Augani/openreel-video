/**
 * The original unversioned worker saved the online navigation in the dynamic
 * cache, but offline starts used the static cache. The new worker never saw
 * that navigation. Adopt only its public response for this running editor.
 * This one-time repair runs after both the worker change and editor startup.
 */
export async function adoptLegacyShell(early: PerformanceEntry[]): Promise<void> {
  const root = location.origin + "/";
  if (location.pathname !== "/" || location.search) return;
  const entry = document.querySelector<HTMLScriptElement>("script[data-openreel-entry]")?.src;
  if (!entry?.startsWith(root + "assets/index-") || !/\/index-[\w-]+\.js$/.test(entry)) return;
  const assets = new Set([entry]);
  function add(url: string) {
    if (url.startsWith(root) && /^assets\/[\w.-]+\.(?:css|js)$/.test(url.slice(root.length))) assets.add(url);
  }
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"],link[rel="stylesheet"]')) add(link.href);
  for (const resource of [...early, ...performance.getEntriesByType("resource")]) add(resource.name);

  const dynamic = await caches.open("openreel-dynamic-v2");
  const shell = await caches.open("openreel-static-v2");
  // A response can reach the editor before its cache write settles. Limit
  // retries and leave the previous version alone if any dependency is absent.
  for (const delay of [0, 100, 350, 1000, 2000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const candidate = await dynamic.match("/");
    if (!candidate) continue;
    if (candidate.url !== root || !publicResponse(candidate) ||
      !/^text\/html\b/i.test(candidate.headers.get("Content-Type") ?? "")) return;
    const html = await candidate.clone().text();
    const script = html.match(/<script\b[^>]*\bdata-openreel-entry\b[^>]*\bsrc="([^"]+)"/i)?.[1];
    if (script !== entry.slice(location.origin.length)) return;

    const saved = new Set((await dynamic.keys()).map(request => request.url));
    if ([...assets].some(url => !saved.has(url))) continue;
    for (const url of assets) {
      const response = await dynamic.match(url, { ignoreVary: true });
      if (!response || !publicResponse(response)) return;
      const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (url.endsWith(".css") ? type !== "text/css" : type !== "text/javascript" && type !== "application/javascript") return;
    }

    // A newer tab may already have promoted its own response.
    const previous = await shell.match("/");
    const date = (response: Response) => Date.parse(response.headers.get("Date") ?? "");
    if (previous && date(candidate) > date(previous)) await shell.put("/", candidate);
    return;
  }
}

function publicResponse(response: Response): boolean {
  return response.status === 200 && !response.redirected &&
    !/\b(no-store|private)\b/i.test(response.headers.get("Cache-Control") ?? "") &&
    !/\b(authorization|cookie)\b/i.test(response.headers.get("Vary") ?? "");
}
