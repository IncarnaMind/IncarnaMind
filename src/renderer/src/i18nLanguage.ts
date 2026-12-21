import type { CoreBridge } from "../../core/api";
import { type Language, resolveLanguage } from "../../core/language";
import { ensureLanguage } from "../../shared/i18n";

const LANGUAGE_KEY = "incarnamind.language";
const isLanguage = (value: string | null): value is Language => value === "en" || value === "zh-CN";

/** Best guess for the interface language before settings arrive, so the right dictionary loads first. */
export function initialLanguage(): Language {
  try {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (isLanguage(param)) return param;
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

export async function langReady<T extends { language: Language }>(settings: T): Promise<T> {
  await prepareLanguage(settings.language);
  return settings;
}

export const readSettings = (core: Pick<CoreBridge, "getSettings">) =>
  core.getSettings().then(langReady);

export const writeSettings = (
  core: Pick<CoreBridge, "updateSettings">,
  patch: Parameters<CoreBridge["updateSettings"]>[0],
) => core.updateSettings(patch).then(langReady);
