import { expect, test } from "@playwright/test";

const languages = [
  { locale: "zh-CN", file: "文件", settingsMenu: "设置与 API 密钥…", settings: "设置", exportMenu: "导出…", exportTitle: "导出" },
  { locale: "fr", file: "Fichier", settingsMenu: "Paramètres et clés API…", settings: "Paramètres", exportMenu: "Exporter…", exportTitle: "Exporter" },
  { locale: "cs", file: "Soubor", settingsMenu: "Nastavení a klíče API…", settings: "Nastavení", exportMenu: "Exportovat…", exportTitle: "Exportovat" },
  { locale: "tr", file: "Dosya", settingsMenu: "Ayarlar ve API anahtarları…", settings: "Ayarlar", exportMenu: "Dışa aktar…", exportTitle: "Dışa aktar" },
  { locale: "vi", file: "Tệp", settingsMenu: "Cài đặt và khóa API…", settings: "Cài đặt", exportMenu: "Xuất…", exportTitle: "Xuất" },
];

for (const language of languages) {
  test(`settings and export dialogs use ${language.locale}`, async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.setItem("openreel-onboarding-complete", "true");
        localStorage.setItem("openreel-mograph-tour-complete", "true");
      } catch {
        /* storage unavailable; the tour just shows */
      }
    });

    await page.goto("/");
    await page.getByRole("button", { name: /Horizontal/ }).click();
    await page.locator('canvas[aria-label^="Program frame"]').waitFor({ timeout: 60_000 });
    await page.evaluate(locale => {
      const store = (window as unknown as {
        __openreelI18n: { setPreference(p: string): void };
      }).__openreelI18n;
      store.setPreference(locale);
    }, language.locale);

    await expect(page.getByText(language.file, { exact: true }).first()).toBeVisible();
    await page.getByText(language.file, { exact: true }).first().click();
    await page.getByRole("menuitem", { name: language.settingsMenu }).click();
    const settings = page.getByRole("dialog");
    await expect(settings).toBeVisible();
    await expect(settings).toContainText(language.settings);
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    await page.getByText(language.file, { exact: true }).first().click();
    await page.getByRole("menuitem", { name: language.exportMenu }).click();
    const exportDialog = page.getByRole("dialog");
    await expect(exportDialog).toBeVisible();
    await expect(exportDialog).toContainText(language.exportTitle);
  });
}
