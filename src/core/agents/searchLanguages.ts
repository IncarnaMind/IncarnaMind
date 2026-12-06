import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { detectLanguage, type TextLanguage } from "../documents/textLanguage";

export interface ScopeLanguage {
  readonly language: TextLanguage;
  readonly documents: number;
}

const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_LANGUAGES: ReadonlySet<string> = new Set(["Chinese", "Japanese", "Korean"]);

const listed = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** Formats Document languages in scope the same way in-app `searchToolDescription` does. */
export function formatScopeLanguages(languages: readonly ScopeLanguage[]): string {
  if (languages.length === 0) return "";
  const names = languages.map((each) =>
    languages.length > 1 ? `${each.language} (${each.documents})` : each.language,
  );
  return listed(names);
}

/**
 * Whether the Documents in scope include a language other than `query`'s, so the outside agent
 * knows to also search translated into that language (#3989).
 */
export function scopeHasOtherLanguage(query: string, languages: readonly ScopeLanguage[]): boolean {
  if (languages.length === 0) return false;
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
  readonly start: number;
  readonly results: number;
  readonly page: number;
  readonly pageSize: number;
  readonly from: number | undefined;
  readonly t: (key: MessageKey, params?: MessageParams) => string;
}): { languages?: string; note: string | null } {
  const {
    query,
    scopeLanguages,
    matchedDocuments,
    unmatchedCount,
    start,
    results,
    page,
    pageSize,
    from,
    t,
  } = input;
  const past =
    start === 0 || start < results
      ? null
      : from !== undefined
        ? t(results === 1 ? "agents.search.fromPastEnd.one" : "agents.search.fromPastEnd.other", {
            from: start,
            count: results,
          })
        : t("agents.search.pastEnd", {
            page,
            last: Math.max(1, Math.ceil(results / pageSize)),
          });
  if (!scopeHasOtherLanguage(query, scopeLanguages)) {
    return { languages: undefined, note: past };
  }
  const languages = formatScopeLanguages(scopeLanguages);
  const weakOrEmpty = matchedDocuments === 0 || unmatchedCount > 0;
  return {
    languages,
    note: past ?? (weakOrEmpty ? t("agents.search.otherLanguages", { languages }) : null),
  };
}
