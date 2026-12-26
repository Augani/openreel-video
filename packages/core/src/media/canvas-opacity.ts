/** Check a decoder's existing 2D surface without reading pixels. */
export function isOpaqueCanvas(canvas: OffscreenCanvas | HTMLCanvasElement): boolean {
  try {
    const context = canvas.getContext("2d");
    // Offscreen 2D contexts do not expose attributes in every browser.
    return !!context &&
      "getContextAttributes" in context &&
      typeof context.getContextAttributes === "function" &&
      context.getContextAttributes()?.alpha === false;
  } catch {
    // Missing or inaccessible attributes cannot establish opacity.
    return false;
  }
}
