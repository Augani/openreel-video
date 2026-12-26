import { beforeAll, describe, expect, it } from "vitest";
import { initLanguage } from "./index";
import { loadDictionary, translate, translateNow } from "./translate";

beforeAll(async () => {
  await Promise.all((["zh-CN", "vi", "tr", "fr", "cs"] as const).map(loadDictionary));
});

describe("translate", () => {
  it("translates known keys", () => {
    expect(translate("zh-CN", "New project…")).toBe("新建项目…");
  });

  it("translates regional workflow labels and preserves placeholders", () => {
    expect(translate("vi", "New project")).toBe("Dự án mới");
    expect(translate("tr", "Create {name} project", { name: "Demo" })).toBe("Demo projesi oluştur");
    expect(translate("vi", "An untranslated label")).toBe("An untranslated label");
  });

  it.each([
    ["fr", "Annuler", "Écraser"],
    ["cs", "Zpět", "Přepsat"],
    ["tr", "Geri al", "Üzerine yaz"],
    ["vi", "Hoàn tác", "Ghi đè"],
  ] as const)("uses editing terms in %s", (locale, undo, overwrite) => {
    expect(translate(locale, "Undo")).toBe(undo);
    expect(translate(locale, "Overwrite")).toBe(overwrite);
    expect(translate(locale, "Create {name} project", { name: "Atlas" })).toContain("Atlas");
    expect(translate(locale, "Example without a translation")).toBe("Example without a translation");
  });

  it("uses editing and mixer terms in Vietnamese", () => {
    expect(translate("vi", "Add stroke")).toBe("Thêm đường viền");
    expect(translate("vi", "Add bus")).toBe("Thêm bus");
    expect(translate("vi", "Add track")).toBe("Thêm track");
    expect(translate("vi", "Dialogue")).toBe("Lời thoại");
    expect(translate("vi", "Mask controls effects only")).toBe("Mặt nạ chỉ điều khiển hiệu ứng");
  });

  it("keeps Vietnamese audio and sync controls consistent with their current states", () => {
    const track = { name: "A1" };
    expect(translate("vi", "Mute {name}", track)).toBe("Tắt tiếng A1");
    expect(translate("vi", "Unmute {name}", track)).toBe("Bật tiếng A1");
    expect(translate("vi", "Clear solo {name}", track)).toBe("Tắt chế độ solo của A1");
    expect(translate("vi", "Sync Lock on: ripple edits keep this track in sync. Click to turn off (Shift+Y)"))
      .toMatch(/^Khóa đồng bộ đang bật.*Nhấp để tắt \(Shift\+Y\)$/);
  });

  it("falls back to English", () => {
    expect(translate("zh-CN", "Not in dictionary")).toBe("Not in dictionary");
  });

  it("interpolates", () => {
    expect(translate("zh-CN", "Mute {name}", { name: "Intro" })).toBe("静音 Intro");
  });

  it("leaves unknown placeholders", () => {
    expect(translate("zh-CN", "Mute {name}", {})).toBe("静音 {name}");
  });

  it("does not re-interpolate brace text in values", () => {
    expect(translate("zh-CN", "Mute {name}", { name: "{x}" })).toBe("静音 {x}");
  });

  it("returns English with interpolation", () => {
    expect(translate("en", "Mute {name}", { name: "Intro" })).toBe("Mute Intro");
  });

  it.each(["constructor", "toString", "__proto__"])(
    "does not resolve the inherited member %s as a translation",
    (key) => {
      expect(translate("zh-CN", key)).toBe(key);
      expect(translate("zh-CN", key, { name: "Intro" })).toBe(key);
    },
  );
});

describe("translateNow", () => {
  it("translates with the current locale for non-React callers", () => {
    initLanguage({ storage: null, systemLanguages: ["en-US"] });
    expect(translateNow("Cancel")).toBe("Cancel");
    initLanguage({
      storage: { getItem: () => "zh-CN", setItem: () => {} },
      systemLanguages: ["en-US"],
    });
    expect(translateNow("Cancel")).toBe("取消");
  });
});
