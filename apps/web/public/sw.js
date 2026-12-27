/**
 * OpenReel Service Worker
 *
 * Handles offline functionality by caching application assets.
 * Implements a cache-first strategy for static assets and network-first for API calls.
 *
 * Requirements: 35.1, 35.2, 35.4
 * - 35.1: Cache all application assets on first load for offline use
 * - 35.2: Function fully for all non-AI features when offline
 * - 35.4: Inform user that AI requires internet connectivity
 */

const CACHE_NAME = "openreel-v2";
const STATIC_CACHE_NAME = "openreel-static-v2";
const DYNAMIC_CACHE_NAME = "openreel-dynamic-v2";

/**
 * Static assets to cache on install
 * These are the core application files needed for offline functionality
 */
const STATIC_ASSETS = ["/", "/index.html", "/manifest.json"];

/**
 * Patterns for assets that should be cached dynamically
 */
const CACHEABLE_PATTERNS = [
  /\.js$/,
  /\.css$/,
  /\.woff2?$/,
  /\.ttf$/,
  /\.eot$/,
  /\.svg$/,
  /\.png$/,
  /\.jpg$/,
  /\.jpeg$/,
  /\.gif$/,
  /\.webp$/,
  /\.ico$/,
  // Enhance Speech: the on-device model and the WASM runtime it runs on, so it works offline after the first use.
  /\/models\/deepfilternet3\/.*\.onnx$/,
  /\/ort\/ort-wasm-simd-threaded\.(wasm|mjs)$/,
];

/**
 * Patterns for requests that should never be cached (AI features, etc.)
 */
const NO_CACHE_PATTERNS = [
  /api\.anthropic\.com/,
  /api\.openai\.com/,
  /whisper/,
  /transcribe/,
  /\/api\//,
];

/**
 * Check if a URL should be cached
 */
function shouldCache(url) {
  const urlString = url.toString();

  // Never cache AI-related requests
  if (NO_CACHE_PATTERNS.some((pattern) => pattern.test(urlString))) {
    return false;
  }

  // Cache if matches cacheable patterns
  return CACHEABLE_PATTERNS.some((pattern) => pattern.test(urlString));
}

/**
 * Check if a request is for an AI feature
 */
function isAIRequest(url) {
  const urlString = url.toString();
  return NO_CACHE_PATTERNS.some((pattern) => pattern.test(urlString));
}

// A deployment can briefly return the previous HTML shell for a new
// module path with status 200. Never save that as a working build asset.
function isBuildResponse(path, response) {
  if (response.status !== 200 || response.redirected) return false;
  if (/\b(no-store|private)\b/i.test(response.headers.get("Cache-Control") || "")) return false;
  const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  return path.endsWith(".css")
    ? type === "text/css"
    : type === "text/javascript" || type === "application/javascript";
}

// Only replace the last working offline shell once the matching editor
// and engine modules load and their cache writes succeed. Limit outstanding
// responses in case a tab closes or fails.
// A worker restart simply leaves the last confirmed shell in place.
const pendingShells = new Map();

function saveAfterStartup(event, response) {
  const id = event.resultingClientId;
  if (id) {
    if (pendingShells.size >= 4) pendingShells.delete(pendingShells.keys().next().value);
    pendingShells.set(id, { response, work: new Set(), failed: false });
  } else {
    // Older engines do not expose a client ID for the navigation.
    event.waitUntil(saveShell(response));
  }
}

function saveShell(response) {
  return caches.open(STATIC_CACHE_NAME)
    .then((cache) => cache.put("/", response))
    .catch(() => undefined);
}

function trackBuildWork(pending, task) {
  if (!pending) return;
  const settled = task.then(() => {}, () => { pending.failed = true; });
  pending.work.add(settled);
  settled.then(() => pending.work.delete(settled));
}

function confirmStartup(event) {
  const id = event.source?.id;
  const pending = pendingShells.get(id);
  if (!pending) return;
  event.waitUntil((async () => {
    // Serving an online request never waits on cache storage. An immediate
    // offline navigation can still use the previous shell while writes finish.
    // A preload can still be in flight when another part of the module
    // graph signals readiness. Each response can start a new cache write.
    while (pending.work.size) await Promise.all(pending.work);
    if (pendingShells.get(id) !== pending) return;
    if (pending.failed) {
      pendingShells.delete(id);
      return;
    }
    // A slower tab from an earlier deployment must not undo this update.
    for (const key of pendingShells.keys()) {
      pendingShells.delete(key);
      if (key === id) break;
    }
    await saveShell(pending.response);
  })());
}

// An unversioned worker saved the incoming HTML in the dynamic cache. Its
// replacement never saw the navigation. Finish the repair in the new worker
// so closing the first tab cannot strand a fully cached editor on an old page.
const legacyRepairs = new Map();

function publicLegacyResponse(response) {
  return response?.status === 200 && !response.redirected &&
    !/\b(no-store|private)\b/i.test(response.headers.get("Cache-Control") || "") &&
    !/\b(authorization|cookie)\b/i.test(response.headers.get("Vary") || "");
}

async function repairLegacyShell(entry, paths) {
  const root = self.location.origin + "/";
  const dynamic = await caches.open(DYNAMIC_CACHE_NAME);
  const shell = await caches.open(STATIC_CACHE_NAME);
  for (const delay of [0, 100, 350, 1000, 2000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const candidate = await dynamic.match("/");
    if (!candidate) continue;
    if (candidate.url !== root || !publicLegacyResponse(candidate) ||
        !/^text\/html\b/i.test(candidate.headers.get("Content-Type") || "")) return;
    const html = await candidate.clone().text();
    const script = html.match(/<script\b[^>]*\bdata-openreel-entry\b[^>]*\bsrc="([^"]+)"/i)?.[1];
    if (script !== entry) return;

    // An earlier worker can still be finishing module writes. Check the
    // saved responses in small batches, without fetching any new assets.
    const saved = new Set((await dynamic.keys()).map(request => request.url));
    if (paths.some(path => !saved.has(self.location.origin + path))) continue;
    for (let i = 0; i < paths.length; i += 8) {
      const batch = paths.slice(i, i + 8);
      const responses = await Promise.all(batch.map(path => dynamic.match(path, { ignoreVary: true })));
      if (!responses.every((response, j) =>
        publicLegacyResponse(response) && isBuildResponse(batch[j], response))) return;
    }
    const previous = await shell.match("/");
    const date = response => Date.parse(response.headers.get("Date") || "");
    if (previous && date(candidate) > date(previous)) await shell.put("/", candidate);
    return;
  }
}

function adoptLegacyShell(event, payload) {
  const client = event.source;
  if (client?.type !== "window" || !client.id ||
      client.url.split("#")[0] !== self.location.origin + "/" ||
      legacyRepairs.has(client.id) || legacyRepairs.size >= 4) return;
  const { entry, assets } = payload || {};
  if (typeof entry !== "string" || !/^\/assets\/index-[\w-]+\.js$/.test(entry) ||
      !Array.isArray(assets) || assets.length > 4096 || !assets.includes(entry) ||
      !assets.every(path => typeof path === "string" && /^\/assets\/[\w.-]+\.(js|css)$/.test(path))) return;
  const repair = repairLegacyShell(entry, assets)
    .catch(() => { /* Keep the last working page if storage is unavailable. */ })
    .finally(() => legacyRepairs.delete(client.id));
  legacyRepairs.set(client.id, repair);
  event.waitUntil(repair);
}

// Only an offline navigation during this one-time transition needs to wait.
// Bound the delay even if a missing asset or stalled cache prevents repair.
async function waitForLegacyRepair() {
  let timer;
  try {
    await Promise.race([
      Promise.all(legacyRepairs.values()),
      new Promise(resolve => { timer = setTimeout(resolve, 1500); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// A fetch arriving as the old worker stops can restart it and strand the
// replacement in "waiting". Let the upgrading editor signal a quiet window.
// Fresh installs and legacy registrations have no handshake. An older or
// closed tab must never hold up an update indefinitely.
let releaseHandoff;
function waitForHandoff() {
  if (!self.registration.active || !self.location.search) return;
  return new Promise(resolve => {
    const timer = setTimeout(finish, 2500);
    function finish() {
      clearTimeout(timer);
      releaseHandoff = undefined;
      resolve();
    }
    releaseHandoff = finish;
  });
}

/**
 * Install event - cache static assets
 */
self.addEventListener("install", (event) => {
  console.log("[ServiceWorker] Installing...");
  const handoff = waitForHandoff();

  event.waitUntil(
    caches
      .open(STATIC_CACHE_NAME)
      .then(async (cache) => {
        // Background worker updates can arrive before a deployment's
        // scripts. Preserve a working shell until the new page confirms.
        if (await cache.match("/")) {
          return cache.add("/manifest.json").catch(() => undefined);
        }
        return cache.addAll(STATIC_ASSETS);
      })
      .then(async () => {
        console.log("[ServiceWorker] Static assets cached");
        await handoff;
        return self.skipWaiting();
      })
      .catch((error) => {
        console.error("[ServiceWorker] Failed to cache static assets:", error);
      })
  );
});

/**
 * Activate event - clean up old caches
 */
self.addEventListener("activate", (event) => {
  console.log("[ServiceWorker] Activating...");

  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => {
              // Delete old versions of our caches
              return (
                name.startsWith("openreel-") &&
                name !== STATIC_CACHE_NAME &&
                name !== DYNAMIC_CACHE_NAME
              );
            })
            .map((name) => {
              console.log("[ServiceWorker] Deleting old cache:", name);
              return caches.delete(name);
            })
        );
      })
      .then(() => {
        console.log("[ServiceWorker] Activated");
        // Take control of all clients immediately
        return self.clients.claim();
      })
  );
});

/**
 * Fetch event - serve from cache or network
 */
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests
  if (request.method !== "GET") {
    return;
  }

  // Skip chrome-extension and other non-http(s) requests
  if (!url.protocol.startsWith("http")) {
    return;
  }

  // Handle AI requests - network only with offline message
  if (isAIRequest(url)) {
    event.respondWith(
      fetch(request).catch(() => {
        // Return a JSON response indicating AI is unavailable offline
        return new Response(
          JSON.stringify({
            error: "AI_OFFLINE",
            message:
              "AI features require an internet connection. Please connect to the internet to use this feature.",
          }),
          {
            status: 503,
            statusText: "Service Unavailable",
            headers: {
              "Content-Type": "application/json",
            },
          }
        );
      })
    );
    return;
  }

  // For navigation requests (HTML pages), use network-first strategy
  if (request.mode === "navigate" && url.origin === self.location.origin) {
    // The worker can outlive a deployment. Replace the same shell that install
    // saved, or CacheStorage.match will find it before the newer dynamic copy.
    const shell = !url.search && (url.pathname === "/" || url.pathname === "/index.html");
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (
            response.status === 200 &&
            !response.redirected &&
            !request.headers.has("Authorization") &&
            /^text\/html\b/i.test(response.headers.get("Content-Type") || "") &&
            !/\b(no-store|private)\b/i.test(response.headers.get("Cache-Control") || "")
          ) {
            const copy = response.clone();
            if (shell) {
              saveAfterStartup(event, copy);
            } else {
              event.waitUntil(
                caches.open(DYNAMIC_CACHE_NAME)
                  .then((cache) => cache.put(request, copy))
                  .catch(() => undefined)
              );
            }
          }
          return response;
        })
        .catch(async () => {
          if (!shell) {
            const saved = await caches.match(request);
            if (saved) return saved;
          }
          if (legacyRepairs.size) await waitForLegacyRepair();
          const cache = await caches.open(STATIC_CACHE_NAME);
          return (await cache.match("/")) || cache.match("/index.html");
        })
    );
    return;
  }

  // For static assets, use cache-first strategy
  if (shouldCache(url)) {
    const buildFile =
      url.origin === self.location.origin &&
      !url.search &&
      !request.headers.has("Authorization") &&
      /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(url.pathname);
    const immutable = buildFile && request.cache === "default";
    const usable = (response) => !buildFile || isBuildResponse(url.pathname, response);
    const pending = buildFile && pendingShells.get(event.clientId);
    const result = caches.match(request).then((cachedResponse) => {
      if (cachedResponse && usable(cachedResponse)) {
        // Vite gives changed modules a new URL. No revalidation per chunk.
        if (immutable) return cachedResponse;
        // Return cached response and update cache in background
        event.waitUntil(
          fetch(request)
            .then((networkResponse) => {
              if (networkResponse.ok && usable(networkResponse)) {
                return caches.open(DYNAMIC_CACHE_NAME)
                  .then((cache) => cache.put(request, networkResponse));
              }
            })
            .catch(() => {
              // Network failed, but we have cache - that's fine
            })
        );
        return cachedResponse;
      }

      // Heal previously cached fallbacks on this navigation. A normal
      // fetch could find the same bad response in the HTTP cache.
      const reload = () => fetch(request, { cache: "reload" });
      let response;
      if (cachedResponse) {
        response = reload();
      } else if (immutable && request.destination === "") {
        // An initial prefetch can use the browser cache. A miss must
        // preserve the original request headers for Vary: Origin.
        response = fetch(request, { mode: "same-origin", cache: "only-if-cached" })
          .then((hit) => {
            if (!hit.ok) return fetch(request);
            return usable(hit) ? hit : reload();
          }, () => fetch(request));
      } else {
        response = fetch(request);
      }
      return response.then((networkResponse) => {
        if (networkResponse.ok && usable(networkResponse)) {
          const responseClone = networkResponse.clone();
          const saving = caches.open(DYNAMIC_CACHE_NAME)
            .then((cache) => cache.put(request, responseClone))
            .catch(() => { if (pending) pending.failed = true; });
          trackBuildWork(pending, saving);
          event.waitUntil(saving);
        } else if (pending) {
          pending.failed = true;
        }
        return networkResponse;
      }, async (error) => {
        // A first-visit fetch has no Origin header. Module and font requests
        // send the page origin, so Vary: Origin can hide that cached copy.
        // Only retry the public, same-origin asset after a network failure.
        if (url.origin === self.location.origin &&
            request.headers.get("Origin") === url.origin &&
            !url.search &&
            /^\/(?:assets\/[\w.-]+\.(?:js|css)|fonts\/[\w.-]+\.(?:css|woff2?))$/.test(url.pathname)) {
          const cache = await caches.open(DYNAMIC_CACHE_NAME);
          const saved = await cache.match(request.url);
          if (saved?.headers.get("Vary")?.trim().toLowerCase() === "origin" && usable(saved)) return saved;
        }
        throw error;
      });
    });
    trackBuildWork(pending, result);
    event.respondWith(result);
    return;
  }

  // For other requests, use network-first strategy
  event.respondWith(
    fetch(request)
      .then((response) => {
        return response;
      })
      .catch(() => {
        return caches.match(request);
      })
  );
});

/**
 * Message event - handle messages from the main thread
 */
self.addEventListener("message", (event) => {
  const { type, payload } = event.data || {};

  switch (type) {
    case "ADOPT_LEGACY_SHELL":
      adoptLegacyShell(event, payload);
      break;

    case "EDITOR_READY":
      confirmStartup(event);
      break;

    case "HANDOFF_READY":
      releaseHandoff?.();
      break;

    case "SKIP_WAITING":
      event.waitUntil(self.skipWaiting());
      break;

    case "GET_CACHE_STATUS":
      getCacheStatus().then((status) => {
        event.ports[0].postMessage({ type: "CACHE_STATUS", payload: status });
      });
      break;

    case "CLEAR_CACHE":
      clearAllCaches().then(() => {
        event.ports[0].postMessage({ type: "CACHE_CLEARED" });
      });
      break;

    case "CHECK_ONLINE":
      event.ports[0].postMessage({
        type: "ONLINE_STATUS",
        payload: { online: navigator.onLine },
      });
      break;
  }
});

/**
 * Get cache status information
 */
async function getCacheStatus() {
  const cacheNames = await caches.keys();
  let totalSize = 0;
  let totalEntries = 0;

  for (const name of cacheNames) {
    if (name.startsWith("openreel-")) {
      const cache = await caches.open(name);
      const keys = await cache.keys();
      totalEntries += keys.length;
    }
  }

  return {
    cacheNames: cacheNames.filter((n) => n.startsWith("openreel-")),
    totalEntries,
    version: CACHE_NAME,
  };
}

/**
 * Clear all OpenReel caches
 */
async function clearAllCaches() {
  const cacheNames = await caches.keys();
  await Promise.all(
    cacheNames
      .filter((name) => name.startsWith("openreel-"))
      .map((name) => caches.delete(name))
  );
}

console.log("[ServiceWorker] Script loaded");
