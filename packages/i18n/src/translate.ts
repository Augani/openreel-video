import { languageStore, type Locale } from "./index";
import { zhCNCore } from "./zh-CN-core";

type Dictionary = Record<string, string>;
const PLACEHOLDER = /\{(\w+)\}/g;
const loaders: Record<Exclude<Locale, "en">, () => Promise<Dictionary>> = {
  "zh-CN": async () => (await import("./zh-CN")).zhCN,
  cs: async () => (await import("./cs.json")).default,
  fr: async () => (await import("./fr.json")).default,
  tr: async () => (await import("./tr.json")).default,
  vi: async () => (await import("./vi.json")).default,
};
const cached = new Map<Locale, Dictionary>();
const pending = new Map<Locale, Promise<void>>();

export async function loadDictionary(locale: Locale = "zh-CN"): Promise<void> {
  if (locale === "en" || cached.has(locale)) return;
  let request = pending.get(locale);
  if (!request) {
    request = loaders[locale]().then(dictionary => {
      cached.set(locale, dictionary);
      if (languageStore.getLocale() === locale) languageStore.refresh();
    }).finally(() => pending.delete(locale));
    pending.set(locale, request);
  }
  await request;
}

/** Load the selected language on startup and whenever the user changes it. */
export function followLanguageDictionary(): () => void {
  let previous: Locale | undefined;
  const update = () => {
    const locale = languageStore.getLocale();
    if (locale === previous) return;
    previous = locale;
    document.documentElement.lang = locale;
    void loadDictionary(locale).catch(() => {
      previous = undefined;
    });
  };
  update();
  return languageStore.subscribe(update);
}

export function translate(
  locale: Locale,
  source: string,
  vars?: Record<string, string | number>,
): string {
  const dictionary = cached.get(locale) ?? (locale === "zh-CN" ? zhCNCore : undefined);
  const template = dictionary && Object.prototype.hasOwnProperty.call(dictionary, source)
    ? dictionary[source] : source;
  if (!vars) return template;
  return template.replace(PLACEHOLDER, (match: string, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}

/** Translate with the store's current locale; for services, stores and bridges. */
export function translateNow(
  source: string,
  vars?: Record<string, string | number>,
): string {
  return translate(languageStore.getLocale(), source, vars);
}
