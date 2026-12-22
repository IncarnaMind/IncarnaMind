import type { CoreBridge } from "../../core/api";
import { type Language, resolveLanguage } from "../../core/language";
import { ensureLanguage } from "../../shared/i18n";

const LANGUAGE_KEY = "incarnamind.language";
const isLanguage = (value: string | null): value is Language => value === "en" || value === "zh-CN";

/** Best guess for the interface language before settings arrive, so the right dictionary loads first. */
export function initialLanguage(): Language {
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (isLanguage(saved)) return saved;
  } catch {
    // Storage unavailable.
  }
  return resolveLanguage("system", navigator.languages);
}

/** Ensures `language`'s dictionary chunk is loaded and remembers it for the next launch. */
export async function prepareLanguage(language: Language): Promise<void> {
  await ensureLanguage(language);
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // Storage unavailable.
  }
}

async function langReady<T extends { language: Language }>(settings: T): Promise<T> {
  await prepareLanguage(settings.language);
  return settings;
}

/**
 * Hands settings to `apply` once their language is there, in the order they came: older ones whose
 * language takes longer to load never replace newer ones.
 */
export function newestSettings<T extends { language: Language }>(apply: (settings: T) => void) {
  let last = 0;
  return async (settings: T): Promise<void> => {
    last += 1;
    const mine = last;
    const ready = await langReady(settings);
    if (mine === last) apply(ready);
  };
}

export const readSettings = (core: Pick<CoreBridge, "getSettings">) =>
  core.getSettings().then(langReady);
