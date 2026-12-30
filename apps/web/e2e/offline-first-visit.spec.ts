import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_PATH } from "./global-setup";
import { importInput, press, programMean, redo, undo } from "./helpers";

test("a returning editor replaces the unversioned worker within the existing scope", async ({ page }) => {
  const dist = process.env.OPENREEL_E2E_DIST;
  test.skip(!dist, "Only the production build installs the service worker.");
  const revision = createHash("sha256").update(readFileSync(join(dist!, "sw.js"))).digest("hex").slice(0, 16);
  // Start with an existing registration before the editor runs its startup code.
  await page.goto("/manifest.json");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");
  const response = await page.goto("/");
  expect(response?.fromServiceWorker()).toBe(true);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toBe(new URL("/sw.js?v=" + revision, page.url()).href);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope)))
    .toEqual([new URL("/", page.url()).href]);
});

test("a late registration from the original editor cannot strand the upgrade", async ({ page, context }) => {
  const dist = process.env.OPENREEL_E2E_DIST;
  test.skip(!dist, "Only the production build installs the service worker.");
  const revision = createHash("sha256").update(readFileSync(join(dist!, "sw.js"))).digest("hex").slice(0, 16);
  const oldTab = await context.newPage();
  await oldTab.goto("/manifest.json");
  const registerLegacy = () => oldTab.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  await registerLegacy();
  await oldTab.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");

  // A second tab finishes registering the old script while the new page
  // is starting. Hold the first registration result until the race is over.
  await page.addInitScript(() => {
    const workers = navigator.serviceWorker;
    const register = workers.register.bind(workers);
    workers.register = async (url, options) => {
      const registration = await register(url, options);
      workers.register = register;
      document.documentElement.dataset.upgradeStarted = "true";
      await new Promise(resolve => window.addEventListener("resume-upgrade", resolve, { once: true }));
      return registration;
    };
  });
  const expected = new URL("/sw.js?v=" + revision, oldTab.url()).href;
  await page.goto("/");
  await page.waitForFunction(() => document.documentElement.dataset.upgradeStarted === "true");
  await oldTab.waitForFunction(url => navigator.serviceWorker.controller?.scriptURL === url, expected);
  await registerLegacy();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");
  await page.evaluate(() => window.dispatchEvent(new Event("resume-upgrade")));
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(expected);
  await expect.poll(() => oldTab.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(expected);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(1);
});

test("one online visit can open an editable timeline offline", async ({ page, context }) => {
  test.skip(!process.env.OPENREEL_E2E_DIST, "The development server does not register the worker.");
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
  });
  // Resource Timing stops recording when its buffer fills. Include late
  // chunks such as the editor itself even when many assets were preloaded.
  const modules = new Set<string>();
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.origin === new URL(page.url()).origin && /^\/assets\/.*\.(js|css)$/.test(url.pathname)) {
      modules.add(url.href);
    }
  });
  // Routing disables Chromium's HTTP cache. Only the application's own cache
  // should keep the second navigation working.
  await page.route("**/*", (route) => route.continue());
  await page.goto("/");
  const create = page.getByRole("button", { name: "Create Horizontal project" });
  const ruler = page.locator("[data-timeline-ruler]").first();
  await create.click();
  await expect(ruler).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  // Include modules still downloading when the ruler first appeared.
  await page.waitForLoadState("networkidle");

  expect([...modules].some(url => url.includes("/EditorInterface-"))).toBe(true);
  const missingAssets = () => page.evaluate(async (urls) => {
    const keys = await caches.keys();
    const entries = await Promise.all(keys.map(async (key) => {
      const cache = await caches.open(key);
      return (await cache.keys()).map((request) => request.url);
    }));
    const stored = new Set(entries.flat());
    return urls.filter((url) => !stored.has(url));
  }, [...modules]);
  await expect.poll(missingAssets, { timeout: 20_000 }).toEqual([]);

  await context.setOffline(true);
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(create).toBeVisible();
  await create.click();
  await expect(ruler).toBeVisible();
  const marker = page.getByTestId("ruler-marker").first();
  await press(page, "m");
  await expect(marker).toBeAttached();
  const id = await marker.getAttribute("data-marker-id");
  expect(id).toBeTruthy();
  await undo(page);
  await expect(marker).not.toBeAttached();
  await redo(page);
  await expect(marker).toHaveAttribute("data-marker-id", id!);
});

test("an autosaved edit can be recovered on the first offline launch", async ({ page, context }) => {
  test.skip(!process.env.OPENREEL_E2E_DIST, "Only the production web build installs the service worker.");
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
  });
  // Keep Chromium's HTTP cache from hiding a missing module in the worker.
  await page.route("**/*", route => route.continue());
  await page.goto("/");
  await page.getByRole("button", { name: "Create Horizontal project" }).click();
  const ruler = page.locator("[data-timeline-ruler]").first();
  await expect(ruler).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await press(page, "m");
  const marker = page.getByTestId("ruler-marker").first();
  await expect(marker).toBeAttached();
  const id = await marker.getAttribute("data-marker-id");
  expect(id).toBeTruthy();
  // Wait for the real autosave, not just the initially blank project.
  const isSaved = () => page.evaluate(async markerId => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("openreel-autosave");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = db.transaction("autosaves").objectStore("autosaves").getAll();
        request.onsuccess = () => resolve(request.result.some(save => save.data.includes(markerId)));
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  }, id!);
  await expect.poll(isSaved, { timeout: 45_000 }).toBe(true);
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  const response = await page.goto("/");
  expect(response?.fromServiceWorker()).toBe(true);
  await page.getByRole("button", { name: "Recover Project", exact: true }).click({ timeout: 15_000 });
  await expect(ruler).toBeVisible();
  await expect(marker).toHaveAttribute("data-marker-id", id!);

  // The first visit to Recent projects may also be offline. Open the same
  // edit from the welcome screen without warming that view online.
  await page.goto("/");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "Recent projects", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Open New Horizontal Video" }).press("Enter", { timeout: 10_000 });
  await expect(ruler).toBeVisible();
  await expect(marker).toHaveAttribute("data-marker-id", id!);
});

test("the offline project menu can reach and reopen an edit beyond its first page", async ({ page, context }) => {
  test.skip(!process.env.OPENREEL_E2E_DIST, "Only the production web build installs the service worker.");
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
  });
  await page.route("**/*", route => route.continue());
  await page.goto("/");
  await page.getByRole("button", { name: "Create Horizontal project" }).click();
  await expect(page.locator("[data-timeline-ruler]").first()).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  await importInput(page).setInputFiles(FIXTURE_PATH);
  await page.getByRole("button", { name: "Media actions for three-scenes.mp4" }).click();
  await page.getByRole("menuitem", { name: "Add to timeline", exact: true }).click();
  await page.getByRole("button", { name: "Match Video" }).click();
  const clip = page.locator("[data-timeline-item-id]").first();
  const clipId = await clip.getAttribute("data-timeline-item-id");
  expect(clipId).toBeTruthy();
  await press(page, "m");
  const marker = page.getByTestId("ruler-marker").first();
  await expect(marker).toBeAttached();
  const id = await marker.getAttribute("data-marker-id");
  expect(id).toBeTruthy();

  // Each switch saves the current project. Leave the marked edit in position 11.
  const trigger = page.getByRole("button", { name: "Project menu", exact: true });
  const menu = page.getByRole("dialog", { name: "Project menu" });
  for (let i = 0; i < 11; ++i) {
    await trigger.press("Enter");
    await menu.getByRole("button", { name: "New Project", exact: true }).press("Enter");
    await expect(menu).not.toBeAttached();
  }
  await expect(marker).not.toBeAttached();
  await trigger.press("Enter");
  const recent = menu.getByRole("group", { name: "Recent Projects" });
  const marked = recent.getByRole("button", { name: "Open New Horizontal Video", exact: true });
  await expect(menu.getByRole("button", { name: /^Open / })).toHaveCount(10);
  await expect(marked).not.toBeAttached();
  await recent.getByRole("button", { name: "More", exact: true }).press("Enter");
  await expect(marked).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).not.toBeAttached();
  await expect(marker).toHaveAttribute("data-marker-id", id!);
  await expect(clip).toHaveAttribute("data-timeline-item-id", clipId!);
  // The saved video stays playable and the bin gets a fresh JPEG even
  // without a network connection or a persisted blob URL.
  await expect.poll(async () => Math.min(...await programMean(page))).toBeGreaterThan(60);
  const poster = page.getByLabel("Select media three-scenes.mp4").locator("img");
  await expect(poster).toHaveJSProperty("naturalWidth", 320);
  await expect(poster).toHaveJSProperty("naturalHeight", 180);
});

test("the first visit from a legacy worker uses the confirmed timeline offline", async ({ page, context }) => {
  test.skip(!process.env.OPENREEL_E2E_DIST, "A production build installs the worker.");
  await page.goto("/manifest.json");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");
  // Original workers refreshed the dynamic copy of "/" while offline navigation
  // continued to read the older static copy. Hold registration until the editor
  // has loaded, so only the outgoing controller sees its initial ready message.
  await page.evaluate(async () => {
    const shell = await caches.open("openreel-static-v2");
    const current = await shell.match("/");
    if (!current) throw new Error("Worker did not cache the editor");
    await (await caches.open("openreel-dynamic-v2")).put("/", current);
    await shell.put("/", new Response("<title>Previous editor</title>", {
      headers: { "Content-Type": "text/html", Date: new Date(0).toUTCString() },
    }));
  });
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    const worker = navigator.serviceWorker;
    if (worker.controller?.scriptURL !== location.origin + "/sw.js") return;
    // A navigation can destroy the page before a page-owned cache write
    // finishes. Only the worker can guarantee completion after this visit.
    const put = Cache.prototype.put;
    Cache.prototype.put = function (request, response) {
      if (request === "/") return new Promise<void>(() => {});
      return put.call(this, request, response);
    };
    const register = worker.register.bind(worker);
    const ready = new Promise<void>(resolve => window.addEventListener("allow-handoff", () => resolve(), { once: true }));
    worker.register = async (url, options) => {
      await ready;
      return register(url, options);
    };
    ServiceWorker.prototype.postMessage = new Proxy(ServiceWorker.prototype.postMessage, {
      apply(send, target, args) {
        if (target.scriptURL === location.origin + "/sw.js" && args[0]?.type === "EDITOR_READY") return;
        return Reflect.apply(send, target, args);
      },
    });
  });
  await page.route("**/*", route => route.continue());
  await page.goto("/");
  const create = page.getByRole("button", { name: "Create Horizontal project" });
  const ruler = page.locator("[data-timeline-ruler]").first();
  const cached = () => page.evaluate(async () => (await (await caches.open("openreel-static-v2")).match("/"))?.text());
  await create.click();
  await expect(ruler).toBeVisible();
  expect(await cached()).toContain("Previous editor");
  const entry = await page.locator("script[data-openreel-entry]").getAttribute("src");
  expect(entry).toMatch(/^\/assets\/index-/);
  await page.evaluate(() => window.dispatchEvent(new Event("allow-handoff")));
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.includes("/sw.js?v="));
  // Reload immediately, without first polling for the new HTML in storage.
  await context.setOffline(true);
  const offline = await page.goto("/");
  expect(offline?.fromServiceWorker()).toBe(true);
  await expect(page.locator("script[data-openreel-entry]")).toHaveAttribute("src", entry!);
  await create.click();
  await expect(ruler).toBeVisible();
});

test("a versioned worker can finish saving its editor before the next one takes control", async ({ page, context }) => {
  const dist = process.env.OPENREEL_E2E_DIST;
  test.skip(!dist, "Only a production build installs the service worker.");
  const revision = createHash("sha256").update(readFileSync(join(dist!, "sw.js"))).digest("hex").slice(0, 16);
  const previous = "/sw.js?v=0000000000000000";
  await page.goto("/manifest.json");
  await page.evaluate(async script => {
    await navigator.serviceWorker.register(script, { scope: "/" });
    await navigator.serviceWorker.ready;
  }, previous);
  await page.waitForFunction(script => navigator.serviceWorker.controller?.scriptURL === location.origin + script, previous);
  await page.evaluate(async () => {
    const shell = await caches.open("openreel-static-v2");
    await shell.put("/", new Response("<title>Previous editor</title>", {
      headers: { "Content-Type": "text/html", Date: new Date(0).toUTCString() },
    }));
  });

  // Only the worker that served the navigation has the pending HTML. Keep
  // the editor's ready message in flight until startup requests have settled.
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    ServiceWorker.prototype.postMessage = new Proxy(ServiceWorker.prototype.postMessage, {
      apply(send, target, args) {
        if (args[0]?.type !== "EDITOR_READY") return Reflect.apply(send, target, args);
        document.documentElement.dataset.readyController = target.scriptURL;
        window.addEventListener("release-ready", () => Reflect.apply(send, target, args), { once: true });
      },
    });
  });
  await page.route("**/*", route => route.continue());
  const online = await page.goto("/");
  expect(online?.fromServiceWorker()).toBe(true);
  const create = page.getByRole("button", { name: "Create Horizontal project" });
  const ruler = page.locator("[data-timeline-ruler]").first();
  await create.click();
  await expect(ruler).toBeVisible();
  const entry = await page.locator("script[data-openreel-entry]").getAttribute("src");
  expect(entry).toMatch(/^\/assets\/index-/);
  await page.waitForLoadState("networkidle");
  const owner = new URL(previous, page.url()).href;
  expect(await page.evaluate(() => document.documentElement.dataset.readyController)).toBe(owner);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(owner);
  await page.evaluate(() => window.dispatchEvent(new Event("release-ready")));
  await page.waitForFunction(script => navigator.serviceWorker.controller?.scriptURL === location.origin + script, "/sw.js?v=" + revision);
  await context.setOffline(true);
  const offline = await page.goto("/");
  expect(offline?.fromServiceWorker()).toBe(true);
  await expect(page.locator("script[data-openreel-entry]")).toHaveAttribute("src", entry!);
  await create.click();
  await expect(ruler).toBeVisible();
});

test("the first visit after a worker handoff restores a missed timeline module", async ({ page, context }) => {
  const dist = process.env.OPENREEL_E2E_DIST;
  test.skip(!dist, "Only a production build installs the service worker.");
  await page.goto("/manifest.json");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");
  await page.addInitScript(() => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    if (navigator.serviceWorker.controller?.scriptURL !== location.origin + "/sw.js") return;
    const worker = navigator.serviceWorker;
    const register = worker.register.bind(worker);
    const ready = new Promise<void>(resolve => window.addEventListener("finish-update", () => resolve(), { once: true }));
    worker.register = async (url, options) => {
      await ready;
      // A panel can keep requesting modules while the replacement installs.
      // The old worker must finish this burst before it hands over the page.
      const assets = performance.getEntriesByType("resource")
        .map(entry => entry.name)
        .filter(name => name.startsWith(location.origin + "/assets/") &&
          name.endsWith(".js") && !name.includes("/EditorInterface-"));
      assets.slice(0, 60).forEach((asset, i) => {
        setTimeout(() => void fetch(asset).then(response => response.arrayBuffer()), i * 3);
      });
      return register(url, options);
    };
  });
  await page.route("**/*", route => route.continue());
  const editor = page.waitForResponse(r => /\/assets\/EditorInterface-[\w-]+\.js$/.test(r.url()));
  await page.goto("/");
  const create = page.getByRole("button", { name: "Create Horizontal project" });
  const ruler = page.locator("[data-timeline-ruler]").first();
  await create.click();
  await expect(ruler).toBeVisible();
  const moduleURL = (await editor).url();
  const stored = () => page.evaluate(async url => !!(await caches.match(url, { ignoreVary: true })), moduleURL);
  await expect.poll(stored).toBe(true);
  // Simulate a response that reached the page but whose write was lost
  // when the old worker stopped. The next online visit must not be required.
  await page.evaluate(async url => {
    for (const key of await caches.keys()) {
      await (await caches.open(key)).delete(url, { ignoreVary: true });
    }
  }, moduleURL);
  expect(await stored()).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-update")));
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.includes("/sw.js?v="));
  await expect.poll(stored, { timeout: 10_000 }).toBe(true);
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  await page.goto("/");
  await create.click();
  await expect(ruler).toBeVisible();
});
