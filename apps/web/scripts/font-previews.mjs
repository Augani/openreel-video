/**
 * Rebuild the labels after changing public/fonts/google-fonts.css:
 *   node scripts/font-previews.mjs
 * Only the bundled font files are read. A preview is never used for editing or export.
 */
/* global document */
import { chromium } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = path.join(root, "src/components/editor/inspector/font-previews");
const fonts = path.join(root, "public/fonts");
const css = await readFile(path.join(fonts, "google-fonts.css"), "utf8");
const browser = await chromium.launch({ channel: process.env.OPENREEL_E2E_CHANNEL || undefined });
try {
  const page = await browser.newPage();
  await page.route("**/*", async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== "https://catalog.invalid") return route.abort();
    if (pathname === "/") return route.fulfill({
      contentType: "text/html", body: "<!doctype html><meta charset=utf-8><style>" + css + "</style>",
    });
    if (!/^\/[\w.-]+\.woff2?$/.test(pathname)) return route.abort();
    return route.fulfill({ path: path.join(fonts, path.basename(pathname)), contentType: "font/woff2" });
  });
  await page.goto("https://catalog.invalid/");
  const { url, ...metrics } = await page.evaluate(async () => {
    const families = [...new Set(Array.from(document.fonts, face => face.family.replace(/['"]/g, "")))].sort();
    const width = 208, lineHeight = 22, scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = families.length * lineHeight * scale;
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = "#fff";
    for (const [row, name] of families.entries()) {
      const font = '400 14px "' + name + '"';
      const faces = await document.fonts.load(font, name);
      if (!faces.length || faces.some(face => face.status !== "loaded")) throw new Error("Missing face for " + name);
      ctx.font = font;
      const bounds = ctx.measureText(name);
      const baseline = (lineHeight + bounds.actualBoundingBoxAscent - bounds.actualBoundingBoxDescent) / 2;
      ctx.fillText(name, 1, row * lineHeight + baseline, width - 2);
    }
    // Quantize coverage at 2x resolution. The UI only uses the alpha channel.
    const atlas = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < atlas.data.length; i += 4) {
      atlas.data[i] = Math.round(atlas.data[i] / 17) * 17;
    }
    ctx.putImageData(atlas, 0, 0);
    return { width, lineHeight, families, url: canvas.toDataURL("image/webp", 0.6) };
  });
  if (!url.startsWith("data:image/webp;base64,") || !metrics.families.length) throw new Error("Could not render labels");
  const bytes = Buffer.from(url.split(",")[1], "base64");
  await writeFile(destination + ".webp", bytes);
  await writeFile(destination + ".json", JSON.stringify(metrics, null, 2) + "\n");
  console.log("Generated", metrics.families.length, "labels in", bytes.length, "bytes");
} finally {
  await browser.close();
}
