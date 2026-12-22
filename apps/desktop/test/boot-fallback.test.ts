// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBootFallback } from "../src/preload/boot-fallback";

function page(html: string, state: Document["readyState"] = "complete") {
  const doc = document.implementation.createHTMLDocument("Editor");
  doc.body.innerHTML = html;
  const retry = vi.fn();
  let ready = state;
  Object.defineProperty(doc, "readyState", { get: () => ready });
  installBootFallback(doc, retry);
  if (state === "complete") doc.dispatchEvent(new Event("DOMContentLoaded"));
  return {
    doc,
    retry,
    parsed() {
      ready = "interactive";
      doc.dispatchEvent(new Event("readystatechange"));
    },
    button: () => doc.querySelector<HTMLButtonElement>("[data-openreel-recovery] button"),
  };
}

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const live = '<div id="root"><main></main></div>';
const empty = '<div id="root"></div>';

describe("desktop startup recovery", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it("offers a manual retry while a deferred script still blocks DOMContentLoaded", async () => {
    const app = page(empty, "loading");
    app.parsed();
    await settle(9999);
    expect(app.button()).toBeNull();
    await settle(1);
    expect(app.retry).not.toHaveBeenCalled();
    expect(app.button()).not.toBeNull();
    app.button()!.click();
    expect(app.retry).toHaveBeenCalledOnce();
  });

  it("can wait for a slow script and drops the prompt when the editor mounts", async () => {
    const app = page(empty, "interactive");
    await settle(10_000);
    const reload = app.button()!;
    expect(reload).not.toBeNull();
    app.doc.getElementById("root")!.append(app.doc.createElement("main"));
    await settle();
    expect(app.button()).toBeNull();
    expect(app.retry).not.toHaveBeenCalled();
  });

  it("does not cover a live editor when its previous root was emptied and replaced", async () => {
    const app = page(live);
    const old = app.doc.getElementById("root")!;
    old.replaceChildren();
    old.outerHTML = live;
    await settle(11_000);
    expect(app.button()).toBeNull();
    expect(app.retry).not.toHaveBeenCalled();
  });

  it("never covers an active editor alongside a leftover loading shell", async () => {
    const app = page('<div id="root"><div data-testid="desktop-boot-shell"></div><main></main></div>');
    await settle(11_000);
    expect(app.button()).toBeNull();
  });

  it.each([empty, ""])("watches a newly inserted or missing root (%s)", async (html) => {
    const app = page(live);
    app.doc.body.innerHTML = html;
    await settle();
    await settle(10_000);
    const reload = app.button()!;
    expect(reload).not.toBeNull();
    // A click can arrive before the mutation observer handles the new root.
    app.doc.getElementById("root")?.remove();
    app.doc.body.insertAdjacentHTML("afterbegin", live);
    reload.click();
    expect(app.retry).not.toHaveBeenCalled();
    await settle();
    expect(app.button()).toBeNull();
  });

  it("does not reset the wait when body portals or an empty loading shell change", async () => {
    const app = page("");
    await settle(6000);
    app.doc.body.insertAdjacentHTML("afterbegin", '<div id="root"><div data-testid="desktop-boot-shell"></div></div>');
    const portal = app.doc.createElement("aside");
    app.doc.body.append(portal);
    await settle(3000);
    portal.remove();
    await settle(1000);
    expect(app.button()).not.toBeNull();
    expect(app.doc.querySelectorAll("[data-openreel-recovery]")).toHaveLength(1);
    app.doc.getElementById("root")!.innerHTML = "<main></main>";
    await settle();
    expect(app.button()).toBeNull();
    expect(app.retry).not.toHaveBeenCalled();
  });

  it("starts a new wait only after a live editor goes blank again", async () => {
    const app = page(live);
    const root = app.doc.getElementById("root")!;
    root.replaceChildren();
    await settle();
    await settle(6000);
    root.innerHTML = "<main></main>";
    await settle();
    root.replaceChildren();
    await settle();
    await settle(5000);
    expect(app.button()).toBeNull();
    await settle(5000);
    expect(app.button()).not.toBeNull();
    expect(app.retry).not.toHaveBeenCalled();
  });
});
