export const LOCALES = ["en", "zh-CN", "cs", "fr", "tr", "vi"] as const;
export type Locale = typeof LOCALES[number];
export type LanguagePreference = "system" | Locale;

export const LANGUAGE_NAMES: Record<Locale, string> = {
  en: "English", "zh-CN": "简体中文", cs: "Čeština", fr: "Français", tr: "Türkçe", vi: "Tiếng Việt",
};

export const LANGUAGE_STORAGE_KEY = "openreel.language";

export interface LanguageSnapshot {
  readonly preference: LanguagePreference;
  readonly locale: Locale;
}

type LanguageStorage = Pick<Storage, "getItem" | "setItem">;

export function isPreference(value: unknown): value is LanguagePreference {
  return value === "system" || LOCALES.some(locale => locale === value);
}

function detectSystemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

function safeLocalStorage(): LanguageStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function resolveLocale(
  preference: LanguagePreference,
  systemLanguages: readonly string[],
): Locale {
  if (preference !== "system") return preference;
  for (const language of systemLanguages) {
    const base = language.toLowerCase().split("-")[0];
    if (base === "zh") return "zh-CN";
    const match = LOCALES.find(locale => locale === base);
    if (match) return match;
  }
  return "en";
}

let snapshot: LanguageSnapshot = { preference: "system", locale: "en" };
let systemLanguages: readonly string[] = detectSystemLanguages();
let storage: LanguageStorage | null = safeLocalStorage();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export const languageStore = {
  getSnapshot(): LanguageSnapshot {
    return snapshot;
  },
  getPreference(): LanguagePreference {
    return snapshot.preference;
  },
  getLocale(): Locale {
    return snapshot.locale;
  },
  setPreference(preference: LanguagePreference): void {
    if (!isPreference(preference)) return;
    const locale = resolveLocale(preference, systemLanguages);
    if (snapshot.preference === preference && snapshot.locale === locale) return;
    snapshot = { preference, locale };
    try {
      storage?.setItem(LANGUAGE_STORAGE_KEY, preference);
    } catch {
      // Storage can be unavailable (private mode, quota); the in-memory choice still applies.
    }
    emit();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Re-render subscribers (e.g. after the full dictionary finishes loading). */
  refresh(): void {
    snapshot = { ...snapshot };
    emit();
  },
};

export interface InitLanguageOptions {
  systemLanguages?: readonly string[];
  /** E2E/test default only; a saved explicit preference always wins. */
  forcedLocale?: Locale;
  storage?: LanguageStorage | null;
}

export function initLanguage(options: InitLanguageOptions = {}): void {
  systemLanguages = options.systemLanguages ?? detectSystemLanguages();
  storage = options.storage === undefined ? safeLocalStorage() : options.storage;

  // Distinguish "no saved preference" from a saved explicit "system": a saved
  // choice (including "system") outranks forcedLocale.
  let saved: LanguagePreference | null = null;
  try {
    const value = storage?.getItem(LANGUAGE_STORAGE_KEY);
    if (isPreference(value)) saved = value;
  } catch {
    // Ignore unreadable storage.
  }

  const preference: LanguagePreference = saved ?? "system";
  const locale: Locale = saved !== null
    ? resolveLocale(saved, systemLanguages)
    : options.forcedLocale ?? resolveLocale(preference, systemLanguages);

  snapshot = { preference, locale };
  emit();
}
