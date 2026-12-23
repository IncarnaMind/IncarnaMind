import { listOf } from "../../shared/i18n/join";
import { detectLanguage, type TextLanguage } from "../documents/textLanguage";
import type { AgentAccessDeps } from "./access/deps";
import { AgentRefusedError } from "./refusals";
import type { ScopeLanguage } from "./searchLanguages";

/** The most languages a check is told to search in: the ones most of its Documents are in. */
const MOST_LANGUAGES = 3;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_LANGUAGES: ReadonlySet<TextLanguage> = new Set(["Chinese", "Japanese", "Korean"]);

/** Whether a search with `words` looks among texts in `language`: a few words are told by their script. */
export function searchesIn(words: string, language: TextLanguage): boolean {
  if (CJK_LANGUAGES.has(language)) return CJK.test(words);
  if (!/\p{Script=Latin}/u.test(words)) return false;
  const latin = detectLanguage((words.match(/\p{Script=Latin}+/gu) ?? []).join(" "), 1);
  return latin === null ? !CJK.test(words) : latin === language;
}

/** The languages of the Documents a search of this Folder reads, read again once its reach changes. */
export function languagesInFolder(
  deps: Pick<AgentAccessDeps, "searchableLanguages" | "reachVersion">,
  scopeOf: (folderIds: string[] | undefined) => readonly string[],
): (folderId: string | null) => readonly ScopeLanguage[] {
  let last: { key: string; languages: readonly ScopeLanguage[] } | undefined;
  return (folderId) => {
    const version = deps.reachVersion?.();
    const key = `${version}\u0000${folderId}`;
    if (version !== undefined && last?.key === key) return last.languages;
    let languages: readonly ScopeLanguage[] = [];
    try {
      const documentIds = scopeOf(folderId === null ? undefined : [folderId]);
      languages = deps.searchableLanguages?.(documentIds) ?? [];
    } catch (error) {
      // The Note's Folder isn't one it may search: a search refuses it in plain words itself.
      if (!(error instanceof AgentRefusedError)) throw error;
    }
    last = { key, languages };
    return languages;
  };
}

export const languageNames = (languages: readonly TextLanguage[]): string =>
  listOf(languages, "en");

/** The sentences asked for again, by the check: a run that takes over from another asks none twice. */
const asked = new WeakMap<object, Set<string>>();
const askedOf = (check: object): Set<string> => {
  const known = asked.get(check) ?? new Set();
  asked.set(check, known);
  return known;
};

/**
 * What a check must search again before a sentence is "not found": a search finds only the
 * language it is in, so the Chinese half of a call was never looked in for an English sentence
 * (#5036). `languagesOf` gives the languages of the Documents a check in that Folder reads.
 */
export function createOtherLanguageSearch(
  languagesOf: (folderId: string | null) => readonly ScopeLanguage[],
) {
  let searches: string[] = [];
  const direct = {};
  const languages = (folderId: string | null): readonly TextLanguage[] => {
    const all = languagesOf(folderId).map((each) => each.language);
    return all.length > 1 ? all.slice(0, MOST_LANGUAGES) : [];
  };
  return {
    languages,
    searched: (query: string) => {
      searches.push(query);
    },
    /**
     * The results to land: all but each "not found" that neither its sentence's own words nor a
     * search since the last report looked for in every language, which `held` says. Only once for a
     * sentence, so a second "not found" stands.
     */
    searchedResults<R extends { n: number; verdict: string }>(
      /** The check all of its runs share, or none for one an agent makes by itself. */
      check: object | undefined,
      results: readonly R[],
      folderId: string | null,
      /** The sentence's line, whose words follow its place (`lineId`). */
      lineOf: (n: number) => string | undefined,
      held: (n: number, languages: string) => void,
    ): R[] {
      const since = searches;
      searches = [];
      const among = results.some((each) => each.verdict === "not-found") ? languages(folderId) : [];
      if (among.length === 0) return [...results];
      const askedOnce = askedOf(check ?? direct);
      return results.filter(({ n, verdict }) => {
        const line = verdict === "not-found" ? lineOf(n) : undefined;
        if (line === undefined || askedOnce.has(line)) return true;
        const words = line.split("\u0000").slice(2).join(" ");
        const missing = among.filter(
          (language) => ![words, ...since].some((each) => searchesIn(each, language)),
        );
        if (missing.length === 0) return true;
        askedOnce.add(line);
        held(n, languageNames(missing));
        return false;
      });
    },
  };
}
