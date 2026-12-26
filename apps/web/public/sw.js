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

/**
 * Install event - cache static assets
 */
self.addEventListener("install", (event) => {
  console.log("[ServiceWorker] Installing...");

  event.waitUntil(
    caches
      .open(STATIC_CACHE_NAME)
      .then((cache) => {
        console.log("[ServiceWorker] Caching static assets");
        return cache.addAll(STATIC_ASSETS);
      })
      .then(() => {
        console.log("[ServiceWorker] Static assets cached");
        // Skip waiting to activate immediately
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
            event.waitUntil(
              caches.open(shell ? STATIC_CACHE_NAME : DYNAMIC_CACHE_NAME)
                .then((cache) => cache.put(shell ? "/" : request, copy))
                .catch(() => undefined)
            );
          }
          return response;
        })
        .catch(async () => {
          if (!shell) {
            const saved = await caches.match(request);
            if (saved) return saved;
          }
          const cache = await caches.open(STATIC_CACHE_NAME);
          return (await cache.match("/")) || cache.match("/index.html");
        })
    );
    return;
  }

  // For static assets, use cache-first strategy
  if (shouldCache(url)) {
    const buildFile =
      request.cache === "default" &&
      url.origin === self.location.origin &&
      !url.search &&
      !request.headers.has("Authorization") &&
      /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(url.pathname);
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          // Vite gives changed modules a new URL. Revalidating every cached
          // chunk competes with the editor for connections on each open.
          if (buildFile && cachedResponse.status === 200 && !cachedResponse.redirected) {
            const type = cachedResponse.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
            if (url.pathname.endsWith(".css")
              ? type === "text/css"
              : type === "text/javascript" || type === "application/javascript") {
              return cachedResponse;
            }
          }
          // Return cached response and update cache in background
          event.waitUntil(
            fetch(request)
              .then((networkResponse) => {
                if (networkResponse.ok) {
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

        // Not in cache, fetch from network
        // The worker may receive a prefetch after the page loaded a hashed
        // module. Try the HTTP cache first. Changing the request can change its
        // Origin, so retry misses with the unmodified request for Vary: Origin.
        const replayedBuildFile =
          request.destination === "" && buildFile;
        const response = replayedBuildFile
          ? fetch(request, { mode: "same-origin", cache: "only-if-cached" })
              .then((hit) => hit.ok ? hit : fetch(request), () => fetch(request))
          : fetch(request);
        return response.then((networkResponse) => {
          if (networkResponse.ok) {
            const responseClone = networkResponse.clone();
            // The first client may navigate away before the write finishes.
            // Keep the worker alive without delaying the response on disk I/O.
            event.waitUntil(
              caches.open(DYNAMIC_CACHE_NAME)
                .then((cache) => cache.put(request, responseClone))
                .catch(() => undefined)
            );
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
            if (saved?.headers.get("Vary")?.trim().toLowerCase() === "origin") return saved;
          }
          throw error;
        });
      })
    );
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
    case "SKIP_WAITING":
      self.skipWaiting();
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
