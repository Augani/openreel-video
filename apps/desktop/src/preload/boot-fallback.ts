/**
 * A missing entry chunk or an error outside React can leave an otherwise
 * healthy renderer with an empty root. This lives in the isolated preload so
 * that retry still works without the renderer bundle. Never reload live work.
 */
export function installBootFallback(doc: Document, retry: () => void): void {
  doc.addEventListener("DOMContentLoaded", () => {
    const root = doc.getElementById("root");
    if (!root) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let panel: HTMLElement | undefined;
    const empty = () => !root.firstElementChild || !!root.querySelector(':scope > [data-testid="desktop-boot-shell"]');
    const refresh = () => {
      clearTimeout(timeout);
      panel?.remove();
      if (!empty()) return;
      timeout = setTimeout(() => {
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
        button.addEventListener("click", () => { if (empty()) retry(); });
        card.append(title, message, button);
        doc.body.append(card);
        panel = card;
      }, 10000);
    };
    // Only direct children change on a root unmount. No observer work during edits.
    new MutationObserver(refresh).observe(root, { childList: true });
    refresh();
  }, { once: true });
}
