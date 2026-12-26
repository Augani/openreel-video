import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadGoogleFont, hideSystemFonts, loadSystemFonts, normalizeGoogleFamily, pickFontUrl, uniqueFamilies } from "./system-fonts";

describe("system fonts", () => {
  it("dedupes and sorts installed families", () => {
    expect(uniqueFamilies([{ family: "Ubuntu" }, { family: "arial" }, { family: "Ubuntu" }, { family: " " }])).toEqual(["arial", "Ubuntu"]);
  });

  it("title-cases typed Google family names", () => {
    expect(normalizeGoogleFamily("  bebas   neue ")).toBe("Bebas Neue");
  });

  it("prefers the latin subset of a css2 stylesheet", () => {
    const css = `/* cyrillic */\n@font-face {\n  font-family: 'X';\n  src: url(https://fonts.gstatic.com/cyr.woff2) format('woff2');\n}\n/* latin */\n@font-face {\n  font-family: 'X';\n  src: url(https://fonts.gstatic.com/latin.woff2) format('woff2');\n}\n`;
    expect(pickFontUrl(css)).toBe("https://fonts.gstatic.com/latin.woff2");
  });

  it("falls back to the only face when there are no subset comments", () => {
    expect(pickFontUrl("@font-face { src: url(https://fonts.gstatic.com/a.ttf) format('truetype'); }")).toBe("https://fonts.gstatic.com/a.ttf");
    expect(pickFontUrl("body {}")).toBeNull();
  });
});

describe("font consent and downloads", () => {
  afterEach(() => {
    hideSystemFonts();
    vi.unstubAllGlobals();
  });

  it("queries installed fonts once per request and cannot unhide a late result", async () => {
    let finish!: (fonts: { family: string }[]) => void;
    const outstanding = new Promise<{ family: string }[]>(resolve => { finish = resolve; });
    const query = vi.fn().mockReturnValueOnce(outstanding).mockResolvedValue([{ family: "Second" }]);
    vi.stubGlobal("queryLocalFonts", query);
    const first = loadSystemFonts();
    const duplicate = loadSystemFonts();
    expect(query).toHaveBeenCalledTimes(1);
    hideSystemFonts();
    const current = await loadSystemFonts();
    finish([{ family: "First" }]);
    expect(await first).toEqual([]);
    expect(await duplicate).toEqual([]);
    expect(current).toEqual(["Second"]);
    expect(await loadSystemFonts()).toEqual(["Second"]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("allows another attempt after permission is denied", async () => {
    const query = vi.fn().mockRejectedValueOnce(new DOMException("", "NotAllowedError")).mockResolvedValue([{ family: "Ready" }]);
    vi.stubGlobal("queryLocalFonts", query);
    await expect(loadSystemFonts()).rejects.toThrow();
    expect(await loadSystemFonts()).toEqual(["Ready"]);
  });

  it.each([
    "https://cdn.example/anything.woff2",
    "https://fonts.gstatic.com.example/fonts/test.woff2",
    "https://user@fonts.gstatic.com/test.woff2",
    "https://fonts.gstatic.com:9000/test.woff2",
    "http://fonts.gstatic.com/test.woff2",
    "javascript:alert(1)",
  ])("does not use an unexpected font source %s", url => {
    expect(pickFontUrl("@font-face {src: url(" + url + ")}")).toBeNull();
  });

  it("does not download a second copy of a catalog family", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const family of ["Poppins", "DM sans", "roboto", "INTER"]) {
      await expect(downloadGoogleFont(family)).rejects.toThrow(/bundled/i);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not send URL parameters masquerading as a family", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(downloadGoogleFont("Any&text=private")).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("limits stylesheet and font responses and omits credentials", async () => {
    const css = "@font-face {src:url(https://fonts.gstatic.com/s/open/example.woff2)}";
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(css, { headers: { "content-type": "text/css" } }))
      .mockResolvedValueOnce(new Response("tiny", { headers: { "content-type": "font/woff2", "content-length": "999999999" } }))
      .mockResolvedValueOnce(new Response(" ".repeat(1024 * 1024 + 1), { headers: { "content-type": "text/css" } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(downloadGoogleFont("test family")).rejects.toThrow(/size/i);
    await expect(downloadGoogleFont("test family")).rejects.toThrow(/size/i);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[0][0]).toBe("https://fonts.googleapis.com/css2?family=Test+Family&display=swap");
    for (const [, options] of fetcher.mock.calls) {
      expect(options).toMatchObject({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    }
  });
});
