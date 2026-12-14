import { listOf } from "../../shared/i18n/join";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { detectLanguage, type TextLanguage } from "../documents/textLanguage";
import type { Language } from "../language";

export interface ScopeLanguage {
  readonly language: TextLanguage;
  readonly documents: number;
}

const HAS_LETTER = /\p{L}/u;
const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_LANGUAGES: ReadonlySet<string> = new Set(["Chinese", "Japanese", "Korean"]);

/** Formats Document languages in scope, joined in the User's interface language. */
export function formatScopeLanguages(
  languages: readonly ScopeLanguage[],
  language: Language = "en",
): string {
  if (languages.length === 0) return "";
  const names = languages.map((each) =>
    languages.length > 1
      ? language === "zh-CN"
        ? `${each.language}（${each.documents}）`
        : `${each.language} (${each.documents})`
      : each.language,
  );
  return listOf(names, language);
}

/**
 * Whether the Documents in scope include a language other than `query`'s, so the outside agent
 * knows to also search translated into that language (#3989).
 */
export function scopeHasOtherLanguage(query: string, languages: readonly ScopeLanguage[]): boolean {
  if (languages.length === 0 || !HAS_LETTER.test(query)) return false;
  if (languages.length > 1) return true;
  const only = languages[0]?.language;
  if (!only) return false;
  const queryCjk = CJK_SCRIPT.test(query);
  if (queryCjk !== CJK_LANGUAGES.has(only)) return true;
  const queryLang = detectLanguage(query, 1);
  return queryLang !== null && queryLang !== only;
}

export function scopeLanguageHint(input: {
  readonly query: string;
  readonly scopeLanguages: readonly ScopeLanguage[];
  readonly matchedDocuments: number;
  readonly unmatchedCount: number;
  readonly language?: Language;
  readonly t: (key: MessageKey, params?: MessageParams) => string;
}): { languages?: string; note: string | null } {
  const { query, scopeLanguages, matchedDocuments, unmatchedCount, language = "en", t } = input;
  if (!scopeHasOtherLanguage(query, scopeLanguages)) {
    return { languages: undefined, note: null };
  }
  const languages = formatScopeLanguages(scopeLanguages, language);
  const weakOrEmpty = matchedDocuments === 0 || unmatchedCount > 0;
  return {
    languages,
    note: weakOrEmpty ? t("agents.search.otherLanguages", { languages }) : null,
  };
}
