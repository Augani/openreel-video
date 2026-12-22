/**
 * A missing entry chunk or an error outside React can leave an otherwise
 * healthy renderer with an empty root. This lives in the isolated preload so
 * that retry still works without the renderer bundle. Never reload live work.
 */
export function installBootFallback(doc: Document, retry: () => void): void {
  // A deferred module can stall DOMContentLoaded indefinitely. The document
  // is already parsed at "interactive", including when the module is missing.
  if (doc.readyState === "loading") doc.addEventListener("readystatechange", watch, { once: true });
  else watch();

  function watch(): void {
    const body = doc.body;
    if (!body) return;
    let observed: HTMLElement | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let panel: HTMLElement | undefined;
    const empty = () => {
      const root = doc.getElementById("root");
      return !root?.firstElementChild || (root.childElementCount === 1 &&
        root.firstElementChild.getAttribute("data-testid") === "desktop-boot-shell");
    };
    const refresh = () => {
      if (!empty()) {
        clearTimeout(timeout);
        timeout = undefined;
        panel?.remove();
        panel = undefined;
        return;
      }
      if (timeout !== undefined || panel?.isConnected) return;
      timeout = setTimeout(() => {
        timeout = undefined;
        if (!empty()) return;
        const card = doc.createElement("section");
        card.setAttribute("role", "alert");
        card.dataset.openreelRecovery = "true";
        card.style.cssText = "position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:16px;background:#15161b;color:#f4f4f5;font:15px system-ui;text-align:center;z-index:2147483647";
        const title = doc.createElement("strong");
        title.textContent = "OpenReel Video";
        title.style.fontSize = "24px";
        const message = doc.createElement("span");
        message.textContent = "The editor is taking longer than expected. You can wait or try again.";
        const button = doc.createElement("button");
        button.type = "button";
        button.textContent = "Reload editor";
        button.style.cssText = "background:#4df3a6;color:#101414;border:0;border-radius:6px;padding:10px 20px;font:600 14px system-ui;cursor:pointer";
        button.addEventListener("click", () => {
          if (panel === card && card.isConnected && empty()) retry();
        });
        card.append(title, message, button);
        doc.body.append(card);
        panel = card;
      }, 10000);
    };
    // Follow only the direct children of body and the current root. Ignore
    // unrelated portals and avoid observing the editor's entire subtree.
    const observer = new MutationObserver(records => {
      const current = doc.getElementById("root");
      if (current !== observed) bind(current);
      else if (records.some(record => record.target === current) || (panel && !panel.isConnected)) refresh();
    });
    function bind(root: HTMLElement | null): void {
      observed = root;
      observer.disconnect();
      observer.observe(body, { childList: true });
      if (root) observer.observe(root, { childList: true });
      refresh();
    }
    bind(doc.getElementById("root"));
  }
}
