import { useSyncExternalStore } from "react";
import {
  initCustomFonts,
  isCustomFontRegistered,
  registerEmbeddedFont,
} from "../components/editor/inspector/font-options";
import { GOOGLE_FONT_SPECS } from "./font-catalog";

interface LocalFontData { family: string }
type QueryLocalFonts = () => Promise<LocalFontData[]>;

const listeners = new Set<() => void>();
let installed: string[] = [];
let pending: Promise<string[]> | null = null;
let generation = 0;

function queryLocalFonts(): QueryLocalFonts | null {
  if (typeof window === "undefined") return null;
  const fn = (window as unknown as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts;
  return typeof fn === "function" ? fn.bind(window) : null;
}

export function isSystemFontAccessSupported(): boolean {
  return queryLocalFonts() !== null;
}

export function uniqueFamilies(fonts: readonly LocalFontData[]): string[] {
  const collator = new Intl.Collator(undefined, { sensitivity: "base" });
  return [...new Set(fonts.map(font => font.family.trim()).filter(Boolean))].sort(collator.compare);
}

function publish(families: string[]) {
  installed = families;
  listeners.forEach(notify => notify());
}

/** Only call in response to a user gesture. Never persist an inventory of local fonts. */
export async function loadSystemFonts(): Promise<string[]> {
  if (installed.length) return installed;
  if (pending) return pending;
  const query = queryLocalFonts();
  if (!query) throw new Error("Local fonts unavailable");
  const request = generation;
  pending = query().then(fonts => {
    if (request !== generation) return [];
    publish(uniqueFamilies(fonts));
    return installed;
  }).finally(() => {
    if (request === generation) pending = null;
  });
  return pending;
}

export function hideSystemFonts(): void {
  generation++;
  pending = null;
  publish([]);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function useSystemFonts(): string[] {
  return useSyncExternalStore(subscribe, () => installed);
}

export function normalizeGoogleFamily(input: string): string {
  return input.trim().replace(/\s+/g, " ").replace(/(^| )\p{L}/gu, part => part.toUpperCase());
}

/** The project format stores one face per family. Prefer a regular Latin file. */
export function pickFontUrl(css: string): string | null {
  const faces = [...css.matchAll(/(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g)];
  const target = faces.find(face => face[1] === "latin") ?? (faces.length === 1 ? faces[0] : null);
  if (!target) return null;
  const raw = /url\(\s*(['"]?)(https:\/\/[^)'"\s]+)\1\s*\)/.exec(target[2])?.[2];
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== "https://fonts.gstatic.com" || url.username || url.password || url.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}

async function readLimited(response: Response, maxSize: number, type: RegExp): Promise<ArrayBuffer> {
  const mime = response.headers.get("content-type")?.split(";")[0].trim() ?? "";
  if (!response.ok || !response.body || !type.test(mime)) {
    await response.body?.cancel();
    throw new Error("Unexpected font response");
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > maxSize) throw new Error("Font size limit exceeded");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxSize) throw new Error("Font size limit exceeded");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.length;
  }
  return buffer.buffer;
}

/** Explicit download only. No project text is sent to the font service. */
export async function downloadGoogleFont(input: string, signal?: AbortSignal): Promise<string> {
  const family = normalizeGoogleFamily(input);
  const inCatalog = Object.keys(GOOGLE_FONT_SPECS).some(name => name.toLowerCase() === family.toLowerCase());
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .-]{0,79}$/u.test(family) || inCatalog) {
    throw new Error("Invalid or bundled font family");
  }
  const request = { signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" } as const;
  const name = encodeURIComponent(family).replace(/%20/g, "+");
  const css = await fetch("https://fonts.googleapis.com/css2?family=" + name + "&display=swap", request);
  const data = await readLimited(css, 1024 * 1024, /^text\/css$/i);
  const url = pickFontUrl(new TextDecoder().decode(data));
  if (!url) throw new Error("No supported font file");
  signal?.throwIfAborted();
  const response = await fetch(url, request);
  const bytes = await readLimited(response, 8 * 1024 * 1024, /^(font\/(woff2?|ttf|otf)|application\/(font-woff|octet-stream|x-font-ttf))$/i);
  await initCustomFonts();
  signal?.throwIfAborted();
  if (isCustomFontRegistered(family)) throw new Error("Font already registered");
  await registerEmbeddedFont(family, bytes, { newOnly: true, signal });
  return family;
}
