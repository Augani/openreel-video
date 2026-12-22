import { describe, expect, it } from "vitest";
import type { MediaItem } from "@openreel/core";
import { findMediaItem } from "./media-lookup";

const media = (id: string) => ({ id, type: "video" } as MediaItem);

describe("project media lookup", () => {
  for (const count of [5, 400]) {
    it(`tracks the current source and preserves first-match order in ${count} items`, () => {
      const items = Array.from({ length: count }, (_, i) => media(String(i)));
      items.push(media("0"));
      expect(findMediaItem(items, "0")).toBe(items[0]);
      expect(findMediaItem(items, "missing")).toBeUndefined();
      const replacement = media("0");
      items[0] = replacement;
      expect(findMediaItem(items, "0")).toBe(replacement);
      const withImport = [...items, media("import")];
      expect(findMediaItem(withImport, "import")).toBe(withImport[count+1]);
      expect(findMediaItem(items, "import")).toBeUndefined();
      items.push(media("extra"));
      expect(findMediaItem(items, "extra")).toBe(items[count+1]);
      const old = items[1];
      items.reverse();
      expect(findMediaItem(items, "1")).toBe(old);
    });
  }
});
