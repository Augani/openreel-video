/**
 * Inlined before the web entry so a broken deployment can explain itself
 * without another download. Never run in the desktop shell or on a lazy import.
 */
// Resource load events reach the document during capture, but do not reach window.
const retryKey = "openreel.startupRetries";
const backoff = [1_000, 4_000, 9_000];

function retryDelay(): number | undefined {
  if (!navigator.onLine) return;
  try {
    const attempt = Number(sessionStorage.getItem(retryKey));
    if (!Number.isInteger(attempt) || attempt < 0 || attempt >= backoff.length) return;
    const next = String(attempt + 1);
    sessionStorage.setItem(retryKey, next);
    // When tab storage is denied or silently discards writes, stay manual.
    if (sessionStorage.getItem(retryKey) === next) return backoff[attempt];
  } catch {
    return;
  }
}

// The language bundle may itself be unavailable.
function labels() {
  let locale = navigator.language;
  try {
    const choice = localStorage.getItem("openreel.language");
    if (choice && choice !== "system") locale = choice;
  } catch { /* Use the browser language. */ }
  switch (locale.split("-")[0]) {
    case "fr": return ["Chargement impossible.", "Nouvelle tentative…", "Réessayer"];
    case "cs": return ["Editor se nepodařilo načíst.", "Zkoušíme to znovu…", "Zkusit znovu"];
    case "tr": return ["Düzenleyici yüklenemedi.", "Yeniden deneniyor…", "Tekrar dene"];
    case "vi": return ["Không thể tải trình biên tập.", "Đang thử lại…", "Thử lại"];
    case "zh": return ["无法加载编辑器。", "正在重试…", "重试"];
    default: return ["The editor couldn’t load.", "Trying again…", "Try again"];
  }
}

function showRetry() {
  const root = document.getElementById("root");
  if (!root || root.hasChildNodes()) return;
  const panel = document.createElement("main");
  panel.style.cssText = "position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:18px;background:#111217;color:#f8f8fa;font:16px system-ui,sans-serif;text-align:center;padding:24px";
  const title = document.createElement("strong");
  title.style.fontSize = "22px";
  title.textContent = "OpenReel Video";
  const message = document.createElement("div");
  message.setAttribute("role", "status");
  const button = document.createElement("button");
  button.type = "button";
  button.style.cssText = "cursor:pointer;border:0;border-radius:8px;padding:10px 20px;background:#2dd4a2;color:#09251c;font:600 15px system-ui,sans-serif";
  const [failed, retrying, action] = labels();
  const delay = retryDelay();
  message.textContent = delay ? failed + " " + retrying : failed;
  button.textContent = action;
  panel.append(title, message, button);
  root.append(panel);

  const at = location.href;
  const reload = () => {
    if (root.isConnected && root.childNodes.length === 1 && root.firstChild === panel && location.href === at) location.reload();
  };
  const timer = delay && window.setTimeout(reload, delay);
  button.onclick = () => {
    window.clearTimeout(timer);
    if (panel.isConnected) location.reload();
  };
}

function onEntry(event: Event) {
  const script = event.target;
  if (!(script instanceof HTMLScriptElement) || !script.hasAttribute("data-openreel-entry")) return;
  document.removeEventListener("error", onEntry, true);
  document.removeEventListener("load", onEntry, true);
  if (event.type === "load") {
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: "EDITOR_READY" });
    } catch { /* Storage may be disabled or the old worker has shut down. */ }
    try { sessionStorage.removeItem(retryKey); } catch { /* No storage. */ }
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", showRetry, { once: true });
  } else {
    showRetry();
  }
}

document.addEventListener("error", onEntry, true);
document.addEventListener("load", onEntry, true);
