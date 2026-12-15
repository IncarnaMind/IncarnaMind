/**
 * Which of the Documents in scope a Question is about, from its words, in
 * English and Chinese: a summary of each of them ("summarise these papers",
 * "总结这些文档"), or the main few ("the two main documents"). A summary of
 * more than `COVERED_AT_ONCE` covers the largest, and says so with an offer
 * of the rest; the main few are the largest, named, with an offer of others.
 * A Document the Question names that it read, when the name fits others too,
 * is named with an offer of those others.
 */
import { displayName } from "../../shared/documentNames";
import type { AnswerCoverage } from "../api";
import { keywordTerms, keywordText } from "../documents/keywords";

export const COVERED_AT_ONCE = 8;

export interface SizedDocument {
  id: string;
  name: string;
  /** Its own title, which the User sees where its name is machine-made (see ../../shared/documentNames). */
  title?: string | null;
  size: number;
}

const SUMMARY =
  /\b(?:summar(?:y|ies|i[sz]e[sd]?|i[sz]ing)|overview|digest|recap|synops[ie]s)\b|总结|概括|概述|摘要|综述|汇总/i;
const DOCUMENT_WORDS = "(?:documents|docs|papers|files|reports)";
const ZH_DOCUMENT_WORDS = "(?:文档|论文|文件|报告)";
const THE_SET = new RegExp(
  `\\b(?:these|those|the|all(?: of)?(?: the| my)?|both|my|each of the|every one of the)\\s+(?:\\d+\\s+|two\\s+|three\\s+|four\\s+|five\\s+|six\\s+|seven\\s+|eight\\s+|nine\\s+|ten\\s+)?${DOCUMENT_WORDS}\\b|\\b(?:each|every)\\s+(?:document|doc|paper|file|report)\\b|这些${ZH_DOCUMENT_WORDS}|这(?:两|几|[二三四五六七八九十]|\\d+)(?:份|篇|个)${ZH_DOCUMENT_WORDS}|(?:所有|全部)的?${ZH_DOCUMENT_WORDS}|每一?(?:份|篇|个)${ZH_DOCUMENT_WORDS}`,
  "i",
);
// "What the documents say about leverage" asks about a topic, which every Document is searched for;
// "a summary about these 2 papers" and "关于这些文档的总结" are about the Documents themselves.
const TOPIC_WORD = /\b(?:about|on|regarding|concerning)\s+|关于|有关|对于/giu;
const SET_FIRST = new RegExp(`^(?:${THE_SET.source})`, "i");
const PLACE_FIRST = /^(?:a|the|my)?\s*(?:new\s+)?(?:page|note|mind)\b/i;

function asksAboutATopic(question: string, names: () => readonly string[]): boolean {
  for (const match of question.matchAll(TOPIC_WORD)) {
    const after = question.slice(match.index + match[0].length).trimStart();
    if (PLACE_FIRST.test(after) || SET_FIRST.test(after)) continue;
    const lower = after.toLocaleLowerCase();
    if (names().some((name) => lower.startsWith(name.toLocaleLowerCase()))) continue;
    return true;
  }
  return false;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
};
const MAIN = new RegExp(
  `\\b(?:the\\s+)?(\\d|one|two|three|four|five)\\s+(?:main|most important|key|principal|core)\\s+${DOCUMENT_WORDS}\\b`,
  "i",
);
const THE_MAIN =
  /\bthe\s+(?:main|most important|key|principal)\s+(?:document|doc|paper|file|report)\b/i;
const ZH_MAIN =
  /(\d|[一两二三四五])(?:份|篇|个)(?:最)?(?:主要|重要|核心)的?(?:文档|论文|文件|报告)|(?:主要|最重要|核心)的(\d|[一两二三四五])(?:份|篇|个)/;

/** What a Question asks of the Documents in scope, `names` theirs: each of them, the main `main`, or neither. */
export function documentsAsked(
  question: string,
  names: () => readonly string[] = () => [],
): { each: boolean; main: number | null } {
  const main = MAIN.exec(question) ?? ZH_MAIN.exec(question);
  const count = main ? (main[1] ?? main[2] ?? "") : "";
  const parsed = Number.parseInt(count, 10);
  const asked = Number.isNaN(parsed) ? (NUMBER_WORDS[count.toLowerCase()] ?? null) : parsed;
  return {
    each: SUMMARY.test(question) && THE_SET.test(question) && !asksAboutATopic(question, names),
    main: asked ?? (THE_MAIN.test(question) ? 1 : null),
  };
}

/**
 * What an Answer covers of `documents` (the Documents in scope, the most text
 * first): the main few or the largest `COVERED_AT_ONCE`, with the rest; null
 * when it covers them all as they are.
 */
export function coverageOf(
  asked: { each: boolean; main: number | null },
  documents: readonly SizedDocument[],
): AnswerCoverage | null {
  const named = (each: SizedDocument) => ({ id: each.id, name: displayName(each) });
  if (asked.main !== null && documents.length > asked.main) {
    return {
      kind: "main",
      used: documents.slice(0, asked.main).map(named),
      rest: documents.slice(asked.main).map((each) => each.id),
    };
  }
  if (asked.each && documents.length > COVERED_AT_ONCE) {
    return {
      kind: "largest",
      used: documents.slice(0, COVERED_AT_ONCE).map(named),
      rest: documents.slice(COVERED_AT_ONCE).map((each) => each.id),
    };
  }
  return null;
}

export interface TitledDocument {
  id: string;
  name: string;
  /** Its own title (see ../documents/title), which may name it where its file name doesn't. */
  title?: string | null;
}

const HAN = /\p{Script=Han}/u;
// "The document" and "这个文件" name no one Document; what "this document" means is #1334's.
const ANY_DOCUMENT = /^(?:documents?|docs?|files?|pdfs?|文档|文件)$/;

const compact = (text: string) => text.replaceAll(" ", "");

const has = (fields: readonly string[], term: string) =>
  fields.some((words) =>
    HAN.test(term)
      ? compact(words).includes(compact(term))
      : words.split(" ").some((word) => word === term || word === `${term}'s`),
  );

const canName = (term: string) =>
  /\p{L}/u.test(term) && compact(term).length >= (HAN.test(term) ? 2 : 3);

/**
 * A Document the Answer used that the Question's words name, when they name others of `documents`
 * (those in scope) too (#1512): the first of `used` (the Documents it cited, in its reply or in a
 * Note, or those its Passages came from when it cited none, in order) whose name or title has the
 * Question's words that some other Document's has as well, and no Document it used has more of
 * them, named as the User sees it, with those others in `excluded` — every Document it used or searched
 * by name — left out; null when there is none.
 */
export function namedCoverage(
  question: string,
  used: readonly string[],
  excluded: readonly string[],
  documents: readonly TitledDocument[],
): AnswerCoverage | null {
  const terms = keywordTerms(question).filter(
    (term) => compact(term).length > 1 && !ANY_DOCUMENT.test(term),
  );
  const words = new Map<string, string[]>();
  const namedBy = (document: TitledDocument, term: string) => {
    let fields = words.get(document.id);
    if (!fields) {
      fields = [document.name, document.title].flatMap((field) =>
        field ? [keywordText(field)] : [],
      );
      words.set(document.id, fields);
    }
    return has(fields, term);
  };
  for (const id of used) {
    const document = documents.find((each) => each.id === id);
    if (!document) continue;
    const said = terms.filter((term) => namedBy(document, term));
    if (!said.some(canName)) continue;
    // Its words are part of a fuller name the Question gives another Document the Answer used:
    // "the Field Report" names no other "report" (#2768).
    const namesAnother = documents.some(
      (each) =>
        used.includes(each.id) &&
        said.every((term) => namedBy(each, term)) &&
        terms.some((term) => !said.includes(term) && namedBy(each, term)),
    );
    if (namesAnother) continue;
    const rest = documents.filter(
      (each) => !excluded.includes(each.id) && said.every((term) => namedBy(each, term)),
    );
    if (rest.length > 0) {
      return {
        kind: "named",
        used: [{ id: document.id, name: displayName(document) }],
        rest: rest.map((each) => each.id),
      };
    }
  }
  return null;
}

/** Runs `namedCoverage` only when at least one Document was used and two are searchable (#4411). */
export function namedCoverageOf(
  question: string,
  used: readonly string[],
  excluded: readonly string[],
  searchable: () => readonly SizedDocument[],
  names: () => readonly { id: string; title?: string | null }[],
): AnswerCoverage | null {
  if (used.length === 0) return null;
  const sized = searchable();
  if (sized.length < 2) return null;
  const withTitles = sized.some((each) => each.title === undefined)
    ? (() => {
        const titles = new Map(names().map((each) => [each.id, each.title]));
        return sized.map((each) => ({ ...each, title: titles.get(each.id) }));
      })()
    : sized;
  return namedCoverage(question, used, excluded, withTitles);
}

const quotedList = (names: readonly string[]) =>
  names.length < 2
    ? `“${names[0] ?? ""}”`
    : `${names
        .slice(0, -1)
        .map((name) => `“${name}”`)
        .join(", ")} and “${names.at(-1)}”`;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `reply` names `field`: as a whole word when it is Latin script, anywhere in it when it is Han. */
function namedFieldIn(reply: string, field: string): boolean {
  const name = field.trim();
  if (name === "") return false;
  if (HAN.test(name)) return reply.toLocaleLowerCase().includes(name.toLocaleLowerCase());
  return new RegExp(
    `(?<![\\p{Script=Latin}\\p{N}])${escapeRegExp(name)}(?![\\p{Script=Latin}\\p{N}])`,
    "iu",
  ).test(reply);
}

/**
 * What to tell the model when its reply leaves out Documents a capped summary
 * left for the next one (#894), as a re-ask after an Answer that named none of
 * them or only some: every Document the next summary takes, how many come
 * after, and to offer to go on. Null when there is no capped summary, or the
 * reply names every one the next summary takes already.
 */
export function coverageNudge(
  coverage: AnswerCoverage | null,
  documents: readonly SizedDocument[],
  reply: string,
): string | null {
  if (coverage?.kind !== "largest") return null;
  const left = documents.filter((document) => coverage.rest.includes(document.id));
  const next = left.slice(0, COVERED_AT_ONCE);
  const after = left.length - next.length;
  const shown = (document: SizedDocument) => displayName(document);
  const named = (document: SizedDocument) =>
    namedFieldIn(reply, document.name) ||
    (shown(document) !== document.name && namedFieldIn(reply, shown(document)));
  const missing = next.filter((document) => !named(document));
  if (missing.length === 0) return null;
  const said = `${quotedList(next.map(shown))} ${next.length === 1 ? "is" : "are"} left for the next summary${after > 0 ? `, and ${after} more ${after === 1 ? "comes" : "come"} after those` : ""}`;
  return `Write the reply again, and don't mention an earlier reply: the User reads only this one. Say in the User's language that ${said}, say why, and offer to go on. Nothing about your searching goes into a Note.`;
}

/**
 * What the model is told of the Documents a Question asks about, `documents`
 * the Documents in scope, the most text first; "" when nothing.
 */
export function coverageInstructions(
  coverage: AnswerCoverage | null,
  each: boolean,
  documents: readonly SizedDocument[],
): string {
  const covered = coverage?.used.map((document) => document.name) ?? [];
  const searchEach =
    "Search each one (search_documents with its document), cite each at least once, and say in your reply which, if any, you couldn't cover. Nothing about your searching goes into a Note.";
  if (coverage?.kind === "main") {
    return `The User asked about the main Documents: IncarnaMind took ${quotedList(covered)}, the largest, and says so above your reply, with an offer of others. Answer from ${covered.length === 1 ? "it" : "these"}; don't ask which.`;
  }
  if (coverage?.kind === "largest") {
    // The reply names what the next summary covers, as the offer above it does no more than count them (#894).
    const rest = documents.filter((document) => coverage.rest.includes(document.id));
    const next = rest.slice(0, COVERED_AT_ONCE).map((document) => displayName(document));
    const after = rest.length - next.length;
    const left =
      after > 0
        ? `the next summary takes ${quotedList(next)}, and ${after} more ${after === 1 ? "comes" : "come"} after those`
        : `${quotedList(next)} ${next.length === 1 ? "is" : "are"} left for the next summary`;
    return `This Answer covers the ${covered.length} largest of the ${documents.length} Documents, as one summary covers ${COVERED_AT_ONCE} at a time: ${quotedList(covered)}. In your reply, not in a Note, say that ${left}, say why, and offer to go on; IncarnaMind says so above your reply too, with a button for it. ${searchEach}`;
  }
  return each && documents.length > 1
    ? `The User asked about each of the ${documents.length} Documents. ${searchEach}`
    : "";
}
