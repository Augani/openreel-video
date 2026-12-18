import { BrowserWindow } from "electron";

/** One entry the picker can show: a screen or a window, with a JPEG/PNG data-URL thumbnail. */
export interface PickerSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnail: string;
}

export interface PickerLabels {
  title: string;
  screens: string;
  windows: string;
  share: string;
  cancel: string;
}

/** Title prefix the picker page uses to hand its answer back (no IPC or preload needed). */
const CHOICE_PREFIX = "openreel-picker:";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only image data URLs go into the page; anything else becomes an empty tile. */
function safeThumbnail(value: string): string {
  return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]*$/.test(value) ? value : "";
}

function tiles(sources: readonly PickerSource[]): string {
  return sources
    .map((source) => {
      const thumb = safeThumbnail(source.thumbnail);
      return `<button class="tile" type="button" data-id="${escapeHtml(source.id)}" title="${escapeHtml(source.name)}">
  <span class="thumb">${thumb ? `<img alt="" src="${thumb}">` : ""}</span>
  <span class="name">${escapeHtml(source.name)}</span>
</button>`;
    })
    .join("\n");
}

/**
 * The picker page. Window titles come from other applications, so every name and id is escaped and the
 * page runs under a CSP that allows nothing but its own inline code and data-URL images.
 */
export function buildPickerHtml(sources: readonly PickerSource[], labels: PickerLabels): string {
  const screens = sources.filter((s) => s.kind === "screen");
  const windows = sources.filter((s) => s.kind === "window");
  const section = (heading: string, list: readonly PickerSource[]): string =>
    list.length ? `<h2>${escapeHtml(heading)}</h2><div class="grid">${tiles(list)}</div>` : "";
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(labels.title)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; background: #141518; color: #e7e8ea; display: flex; flex-direction: column; height: 100vh; }
  header { padding: 18px 20px 6px; font-size: 16px; font-weight: 600; }
  main { flex: 1; overflow: auto; padding: 0 20px 12px; }
  h2 { font-size: 12px; font-weight: 600; color: #9a9ca3; text-transform: uppercase; letter-spacing: .04em; margin: 14px 0 8px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
  .tile { all: unset; cursor: pointer; display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 10px; border: 2px solid transparent; background: #1c1d21; }
  .tile:hover { background: #24262b; }
  .tile:focus-visible { outline: 2px solid #5b9cff; outline-offset: 2px; }
  .tile[aria-pressed="true"] { border-color: #34d399; background: #1d2a25; }
  .thumb { aspect-ratio: 16 / 10; border-radius: 6px; background: #0d0e10; display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .thumb img { max-width: 100%; max-height: 100%; }
  .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #cfd1d6; }
  footer { display: flex; justify-content: flex-end; gap: 10px; padding: 12px 20px 16px; border-top: 1px solid #24262b; }
  footer button { font: inherit; padding: 8px 16px; border-radius: 8px; border: 1px solid #33353b; background: transparent; color: #e7e8ea; cursor: pointer; }
  footer button.primary { background: #34d399; border-color: #34d399; color: #0b1410; font-weight: 600; }
  footer button:disabled { opacity: .4; cursor: default; }
</style></head>
<body>
<header>${escapeHtml(labels.title)}</header>
<main>${section(labels.screens, screens)}${section(labels.windows, windows)}</main>
<footer><button type="button" id="cancel">${escapeHtml(labels.cancel)}</button><button type="button" id="share" class="primary" disabled>${escapeHtml(labels.share)}</button></footer>
<script>
  const prefix = ${JSON.stringify(CHOICE_PREFIX)};
  const tiles = Array.from(document.querySelectorAll(".tile"));
  const share = document.getElementById("share");
  let chosen = null;
  const answer = (id) => { document.title = prefix + (id === null ? "cancel" : "choose:" + id); };
  const select = (tile) => {
    tiles.forEach((t) => t.setAttribute("aria-pressed", String(t === tile)));
    chosen = tile.dataset.id; share.disabled = false;
  };
  tiles.forEach((tile) => {
    tile.addEventListener("click", () => select(tile));
    tile.addEventListener("dblclick", () => { select(tile); answer(chosen); });
  });
  share.addEventListener("click", () => { if (chosen) answer(chosen); });
  document.getElementById("cancel").addEventListener("click", () => answer(null));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") answer(null);
    if (e.key === "Enter" && chosen && document.activeElement && document.activeElement.id !== "cancel") { e.preventDefault(); answer(chosen); }
  });
  if (tiles[0]) { select(tiles[0]); tiles[0].focus(); }
</script>
</body></html>`;
}

/**
 * Reads the picker's answer from its page title: the chosen source id, null for cancel, undefined when the
 * title is not an answer (e.g. the initial document title).
 */
export function parsePickerTitle(title: string): string | null | undefined {
  if (!title.startsWith(CHOICE_PREFIX)) return undefined;
  const rest = title.slice(CHOICE_PREFIX.length);
  if (rest === "cancel") return null;
  if (rest.startsWith("choose:") && rest.length > "choose:".length) return rest.slice("choose:".length);
  return undefined;
}

/**
 * Shows a modal screen/window picker and resolves with the chosen source id, or null when the user cancels
 * or closes it. The page is sandboxed with no preload: it reports its choice through its document title.
 */
export function pickDisplaySource(
  sources: readonly PickerSource[],
  labels: PickerLabels,
  parent?: BrowserWindow | null,
): Promise<string | null> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      parent: parent ?? undefined,
      modal: Boolean(parent),
      width: 780,
      height: 580,
      minWidth: 480,
      minHeight: 360,
      title: labels.title,
      backgroundColor: "#141518",
      autoHideMenuBar: true,
      minimizable: false,
      maximizable: false,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    let settled = false;
    const finish = (id: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(id);
      if (!win.isDestroyed()) win.close();
    };
    win.webContents.on("page-title-updated", (event, title) => {
      event.preventDefault();
      const choice = parsePickerTitle(title);
      if (choice !== undefined) finish(choice);
    });
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.once("ready-to-show", () => win.show());
    win.on("closed", () => finish(null));
    void win
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildPickerHtml(sources, labels))}`)
      .catch(() => finish(null));
  });
}
