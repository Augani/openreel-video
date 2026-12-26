import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = process.env.OPENREEL_E2E_DIST;
test.skip(!dist, "Only the production web build has the entry guard.");

function entryPath() {
  const html = readFileSync(join(dist!, "index.html"), "utf8");
  const entry = /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html)?.[1];
  if (!entry) throw new Error("Missing web entry");
  return new URL(entry, "https://editor.invalid/").pathname;
}

async function failEntry(page: Page, count: number) {
  const path = entryPath();
  let requests = 0;
  await page.route(url => url.pathname === path, async route => {
    if (++requests > count) return route.continue();
    await route.fulfill({ status: 200, contentType: "text/html", body: "<html>Previous deployment</html>" });
  });
  return () => requests;
}

const welcome = (page: Page) => page.getByRole("button", { name: "Create Horizontal project" });

test("a misrouted entry recovers on first visit and cannot refresh an open edit", async ({ page }) => {
  const requests = await failEntry(page, 1);
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
  });
  await page.goto("/#/welcome");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(welcome(page)).toBeVisible({ timeout: 15_000 });
  expect(requests()).toBe(2);
  expect(page.url()).toMatch(/\/#\/welcome$/);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("openreel.startupRetries"))).toBeNull();
  await welcome(page).click();
  const ruler = page.locator("[data-timeline-ruler]").first();
  await expect(ruler).toBeVisible();
  // A subsequent failure must not schedule another navigation.
  await page.evaluate(() => {
    document.querySelector('script[type="module"][src]')!.dispatchEvent(new Event("error"));
  });
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await page.waitForTimeout(1_500);
  await expect(ruler).toBeVisible();
  expect(requests()).toBe(2);
});

test("a persistent outage keeps project data and offers manual recovery without a reload loop", async ({ page }) => {
  const requests = await failEntry(page, 4);
  await page.addInitScript(() => {
    if (localStorage.getItem("project-fixture") === null && !sessionStorage.getItem("openreel.startupRetries")) {
      localStorage.setItem("project-fixture", "intact");
    }
  });
  await page.goto("/");
  const retry = page.getByRole("button", { name: "Try again" });
  await expect.poll(requests, { timeout: 45_000 }).toBe(4);
  await expect(retry).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("The editor couldn’t load.");
  expect(requests()).toBe(4);
  expect(await page.evaluate(() => localStorage.getItem("project-fixture"))).toBe("intact");
  await retry.click();
  await expect(welcome(page)).toBeVisible();
  expect(requests()).toBe(5);
});

test("unavailable tab storage permits a manual retry only", async ({ page }) => {
  const requests = await failEntry(page, 1);
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", { get() { throw new Error("storage disabled"); }, configurable: true });
  });
  await page.goto("/");
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("The editor couldn’t load.");
  await page.waitForTimeout(1_500);
  expect(requests()).toBe(1);
});

test("a previous HTML cache entry is repaired on the next controlled navigation", async ({ page, context }) => {
  await page.goto("/");
  await expect(welcome(page)).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForLoadState("networkidle");
  const path = entryPath();
  await page.evaluate(async path => {
    const names = (await caches.keys()).filter(name => name.startsWith("openreel-dynamic-"));
    if (names.length !== 1) throw new Error("Expected one dynamic asset cache");
    const cache = await caches.open(names[0]);
    await cache.put(path, new Response("<html/>", { headers: { "Content-Type": "text/html" } }));
  }, path);
  const response = await page.reload();
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(welcome(page)).toBeVisible();
  // The server varies on Origin. The stored module request carries the
  // document origin, whereas this inspection by URL has no such header.
  await expect.poll(() => page.evaluate(async path =>
    (await caches.match(path, { ignoreVary: true }))?.headers.get("content-type"), path))
    .toMatch(/javascript/);
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  const offline = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(offline?.fromServiceWorker()).toBe(true);
  await expect(welcome(page)).toBeVisible();
});

test("a broken update cannot replace the last working offline editor", async ({ page, context }) => {
  await page.goto("/");
  await expect(welcome(page)).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForLoadState("networkidle");
  await welcome(page).click();
  await expect(page.locator("[data-timeline-ruler]").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  const entry = entryPath();
  const html = readFileSync(join(dist!, "index.html"), "utf8");
  const missing = "/assets/index-OUTAGE00.js";
  const offlineShell = () => page.evaluate(async () => (await caches.match("/"))?.text());
  await expect.poll(offlineShell).toContain(entry);
  let offline = false;
  await context.route(url => url.pathname === "/" || url.pathname === missing, async route => {
    if (offline) return route.abort("internetdisconnected");
    const doc = new URL(route.request().url()).pathname === "/";
    await route.fulfill({
      status: 200, contentType: "text/html",
      headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
      body: doc ? html.replace(entry, missing) : html,
    });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  offline = true;
  await context.setOffline(true);
  await expect(welcome(page)).toBeVisible({ timeout: 12_000 });
  expect(await offlineShell()).toContain(entry);
  await welcome(page).click();
  await expect(page.locator("[data-timeline-ruler]").first()).toBeVisible();
});

test("a confirmed web update becomes the next offline start page", async ({ page, context }) => {
  await page.goto("/");
  await expect(welcome(page)).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForLoadState("networkidle");
  const html = readFileSync(join(dist!, "index.html"), "utf8");
  const updated = html.replace(/<title>.*?<\/title>/, "<title>OpenReel updated</title>");
  await context.route(url => url.pathname === "/", route => route.fulfill({
    contentType: "text/html", body: updated,
    headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
  }), { times: 1 });
  const response = await page.goto("/");
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(welcome(page)).toBeVisible();
  await welcome(page).click();
  await expect(page.locator("[data-timeline-ruler]").first()).toBeVisible();
  await expect.poll(() => page.evaluate(async () =>
    (await (await caches.match("/"))?.text())?.includes("<title>OpenReel updated</title>"))).toBe(true);
  await context.setOffline(true);
  const offline = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(offline?.fromServiceWorker()).toBe(true);
  expect(await offline?.text()).toContain("<title>OpenReel updated</title>");
  await expect(welcome(page)).toBeVisible();
});

test("a missing startup dependency retries in the editor language", async ({ page }) => {
  const html = readFileSync(join(dist!, "index.html"), "utf8");
  const dependency = /<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/.exec(html)?.[1];
  if (!dependency) throw new Error("Expected a preloaded entry dependency");
  const path = new URL(dependency, "https://editor.invalid/").pathname;
  await page.addInitScript(() => { localStorage.setItem("openreel.language", "fr"); });
  // A preload and the corresponding module import can be separate requests.
  let visits = 0;
  page.on("request", request => { if (request.isNavigationRequest()) visits++; });
  await page.route(url => url.pathname === path, route => visits === 1
    ? route.fulfill({ contentType: "text/html", body: "<html/>" })
    : route.continue());
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Réessayer" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Créer un projet Paysage" })).toBeVisible();
  expect(visits).toBe(2);
  await expect.poll(() => page.evaluate(() => performance.getEntriesByName("openreel:entry").length)).toBe(1);
});

test("a valid welcome page with a missing editor module keeps the previous offline timeline", async ({ page, context }) => {
  await page.goto("/");
  await expect(welcome(page)).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await welcome(page).click();
  await expect(page.locator("[data-timeline-ruler]").first()).toBeVisible();
  await page.waitForLoadState("networkidle");

  const entry = entryPath();
  const html = readFileSync(join(dist!, "index.html"), "utf8");
  const main = readFileSync(join(dist!, entry), "utf8");
  const update = "/assets/index-PARTIAL0.js";
  const missing = "/assets/EditorInterface-PARTIAL0.js";
  const code = main.replace(/EditorInterface-[\w-]{8}\.js/g, missing.slice("/assets/".length));
  expect(code).not.toBe(main);
  let offline = false;
  const outage = new Set(["/", update, missing]);
  let requested!: () => void;
  const started = new Promise<void>(resolve => { requested = resolve; });
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  await context.route(url => outage.has(url.pathname), async route => {
    if (offline) return route.abort("internetdisconnected");
    const path = new URL(route.request().url()).pathname;
    if (path === missing) {
      requested();
      await delayed;
    }
    const script = path === update;
    return route.fulfill({
      status: 200, contentType: script ? "application/javascript" : "text/html",
      headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
      body: script ? code : html.replace(entry, update),
    });
  });

  const failed = page.waitForResponse(response => new URL(response.url()).pathname === missing);
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(welcome(page)).toBeVisible();
    await started;
    // A second import path can signal readiness before the failed preload
    // responds. Wait for the worker to process the message in that order.
    await page.evaluate(() => new Promise<void>(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
      const worker = navigator.serviceWorker.controller!;
      worker.postMessage({ type: "EDITOR_READY" });
      worker.postMessage({ type: "CHECK_ONLINE" }, [channel.port2]);
    }));
  } finally {
    finish();
  }
  await failed;
  await page.waitForLoadState("networkidle");
  const saved = await page.evaluate(async () => (await caches.match("/"))?.text());
  expect(saved).toContain(entry);
  offline = true;
  await context.setOffline(true);
  await page.goto("/");
  await welcome(page).click();
  await expect(page.locator("[data-timeline-ruler]").first()).toBeVisible();
});
