import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: vi.fn() }));

import { buildPickerHtml, parsePickerTitle, type PickerSource } from "../src/main/display-picker";

const labels = { title: "Choose what to share", screens: "Screens", windows: "Windows", share: "Share", cancel: "Cancel" };
const png = "data:image/png;base64,iVBORw0KGgo=";

describe("buildPickerHtml", () => {
  it("groups screens and windows under their headings", () => {
    const html = buildPickerHtml(
      [
        { id: "screen:1:0", name: "Entire screen", kind: "screen", thumbnail: png },
        { id: "window:9:0", name: "Notes", kind: "window", thumbnail: png },
      ],
      labels,
    );
    expect(html.indexOf("<h2>Screens</h2>")).toBeLessThan(html.indexOf('data-id="screen:1:0"'));
    expect(html.indexOf("<h2>Windows</h2>")).toBeLessThan(html.indexOf('data-id="window:9:0"'));
    expect(html).toContain("Content-Security-Policy");
  });

  it("omits an empty section", () => {
    const html = buildPickerHtml([{ id: "screen:1:0", name: "Entire screen", kind: "screen", thumbnail: png }], labels);
    expect(html).not.toContain("<h2>Windows</h2>");
  });

  it("escapes window titles and ids written by other applications", () => {
    const hostile: PickerSource = {
      id: 'window:1"><script>x</script>',
      name: '<img src=x onerror=alert(1)> & "quotes"',
      kind: "window",
      thumbnail: png,
    };
    const html = buildPickerHtml([hostile], labels);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot;");
  });

  it("drops a thumbnail that is not an image data URL", () => {
    const html = buildPickerHtml(
      [{ id: "screen:1:0", name: "S", kind: "screen", thumbnail: 'javascript:alert(1)"' }],
      labels,
    );
    expect(html).not.toContain("javascript:");
  });
});

describe("parsePickerTitle", () => {
  it("reads a choice, a cancel, and ignores other titles", () => {
    expect(parsePickerTitle("openreel-picker:choose:window:9:0")).toBe("window:9:0");
    expect(parsePickerTitle("openreel-picker:cancel")).toBeNull();
    expect(parsePickerTitle("Choose what to share")).toBeUndefined();
    expect(parsePickerTitle("openreel-picker:choose:")).toBeUndefined();
  });
});
