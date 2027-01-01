import { listOf } from "../../shared/i18n/join";
import {
  detectLanguage,
  detectOwnLanguage,
  LANGUAGE_SAMPLE,
  type TextLanguage,
} from "../documents/textLanguage";
import { textStart } from "../mindText";
import type { AgentAccessDeps } from "./access/deps";
import { askedAgain, wordsOfLine } from "./askedAgain";
import { figuresIn } from "./otherLanguageFigures";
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

/** A sentence's amounts as those of `languages` it isn't in write them (`figuresIn`), "" for none. */
export const otherFiguresIn = (languages: readonly ScopeLanguage[]) => (text: string) =>
  /\p{L}/u.test(text)
    ? figuresIn(
        text,
        languages.map((each) => each.language).filter((each) => !searchesIn(text, each)),
      )
    : "";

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

export const startOfNote =
  (deps: Pick<AgentAccessDeps, "mindBlocks">) =>
  (mindId: string): string =>
    deps.mindBlocks(mindId, (blocks) => textStart(blocks, LANGUAGE_SAMPLE));

/** Whether `text` is in another language than `language`; one too short to tell is told by its script. */
function inAnotherLanguage(text: string, language: TextLanguage | undefined): boolean {
  if (language === undefined || !/\p{L}/u.test(text)) return false;
  const own = detectOwnLanguage(text);
  return own === null ? CJK_LANGUAGES.has(language) !== CJK.test(text) : own !== language;
}

export const languageNames = (languages: readonly TextLanguage[]): string =>
  listOf(languages, "en");

/**
 * What a check must search again before a sentence is "not found": a search finds only the
 * language it is in, so the Chinese half of a call was never looked in for an English sentence
 * (#5036), nor English contracts for a Chinese report's. `languagesOf` gives the languages of the
 * Documents a check in that Folder reads.
 */
export function createOtherLanguageSearch(
  languagesOf: (folderId: string | null) => readonly ScopeLanguage[],
  /** The start of a Note's text, which says what language it is in. */
  startOf: (mindId: string) => string,
) {
  let searches: string[] = [];
  const languages = (mindId: string, folderId: string | null): readonly TextLanguage[] => {
    const all = languagesOf(folderId);
    if (all.length === 1 && !inAnotherLanguage(startOf(mindId), all[0]?.language)) return [];
    return all.slice(0, MOST_LANGUAGES).map((each) => each.language);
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
      check: object | undefined,
      results: readonly R[],
      mindId: string,
      folderId: string | null,
      /** The sentence's line (`wordsOfLine`). */
      lineOf: (n: number) => string | undefined,
      held: (n: number, languages: string) => void,
    ): R[] {
      const since = searches;
      searches = [];
      const among = results.some((each) => each.verdict === "not-found")
        ? languages(mindId, folderId)
        : [];
      if (among.length === 0 || !check) return [...results];
      return results.filter(({ n, verdict }) => {
        const line = verdict === "not-found" ? lineOf(n) : undefined;
        if (line === undefined || askedAgain.has(check, line)) return true;
        const words = wordsOfLine(line);
        const missing = among.filter(
          (language) => ![words, ...since].some((each) => searchesIn(each, language)),
        );
        // One searched for stands too when it is reported again, as for its explanation (#3886).
        askedAgain.first(check, line);
        if (missing.length === 0) return true;
        held(n, languageNames(missing));
        return false;
      });
    },
  };
}
