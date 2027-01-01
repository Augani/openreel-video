/* global process, location, document, window */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { URL } from "node:url";
import { _electron as electron } from "@playwright/test";

export function desktopTarget(dir) {
  const html = readFileSync(resolve(dir, "index.html"), "utf8");
  const entry = html.match(/<script [^>]*src="([^"]*\/assets\/index-[^"]+\.js)"/)?.[1];
  assert(entry, "Expected a production desktop renderer in " + dir);
  return { dir, entry };
}

/** Exercise the production shell offline, isolated from installed apps and their profiles. */
export async function withDisposableDesktop(target, run) {
  const executablePath = createRequire(new URL("../../desktop/package.json", import.meta.url))("electron");
  const work = realpathSync(mkdtempSync(join(tmpdir(), "openreel-desktop-")));
  const profile = join(work, "profile"), endpoint = join(profile, "mcp.json");
  let app;
  try {
    mkdirSync(profile);
    mkdirSync(join(work, "web"));
    cpSync(new URL("../../desktop/dist", import.meta.url), join(work, "desktop/dist"), { recursive: true });
    symlinkSync(resolve(target.dir), join(work, "web/dist"), "junction");
    // Only this disposable main process sees the window and directory overrides.
    writeFileSync(join(work, "start.cjs"), `
      const { app } = require("electron");
      if (process.platform === "darwin") app.setActivationPolicy("prohibited");
      for (const key of ["home", "appData", "userData", "sessionData", "documents", "downloads",
                         "music", "videos", "pictures", "logs", "crashDumps", "temp"]) app.setPath(key, process.env.HOME);
      app.on("browser-window-created", (_, win) => {
        win.show = win.showInactive = win.focus = () => {};
        win.webContents.setBackgroundThrottling(false);
      });
      require("./desktop/dist/main/index.js");
    `);
    app = await electron.launch({
      executablePath, cwd: work,
      args: [join(work, "start.cjs"), "--user-data-dir=" + profile, "--disable-background-networking", "--enable-precise-memory-info"],
      env: {
        HOME: profile, CFFIXED_USER_HOME: profile, TMPDIR: profile, PATH: process.env.PATH,
        DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        SystemRoot: process.env.SystemRoot, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
        LANG: "en_US.UTF-8", OPENREEL_PERF: "1", OPENREEL_MCP_ENDPOINT_FILE: endpoint,
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => location.protocol === "app:" && document.querySelector("#root")?.children.length);
    assert.equal(await page.evaluate(() => window.openreel?.platform), "desktop");
    assert(await page.evaluate(src => [...document.scripts].some(s => s.getAttribute("src") === src), target.entry));
    target.electron = await app.evaluate(() => process.versions.electron);
    await page.context().setOffline(true);
    assert(await app.evaluate(({ app, BrowserWindow }, dir) =>
      app.getPath("userData") === dir && app.getPath("sessionData") === dir &&
      BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused()), profile));
    await run(page, endpoint);
  } finally {
    if (app) {
      const closed = app.waitForEvent("close");
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await closed;
    }
    rmSync(work, { recursive: true, maxRetries: 3 });
  }
}
