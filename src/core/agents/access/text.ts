import type { NodeJSON } from "../../../shared/blockJson";
import { matchingTerms } from "../../answers/citing";
import { tokenParts, tokensOfParts } from "../../answers/context";
import { GENERATED_MARK, type Mind, NOTE_TAB_NODE } from "../../api";
import { CITATION_TOKEN } from "../citations";
import { sentenceSpansOf } from "../passageSentences";
import { PASSAGE_CHARS } from "../passageWindowFormat";
import { HELD_PICTURE, holdPictures } from "../pictures";
import { safeSlice } from "../resultBound";
import { openTabs, TAB_FENCE } from "../tabs";
import { CHART_FENCE } from "../visuals";
import {
  CLOSERS,
  HAN,
  LOOK_WORDS_TOKENS,
  MAX_UNCITED,
  READY_QUOTE_CHARS,
  STOPS,
} from "./constants";
import type { ToldVersions } from "./noteTypes";
import type { AgentCheckedCitation } from "./readTypes";

export const firstWords = (text: string): string => {
  let wide = 0;
  let other = 0;
  let end = 0;
  for (const char of text) {
    const part = tokenParts(char);
    if (tokensOfParts(wide + part.wide, other + part.other) > LOOK_WORDS_TOKENS) break;
    wide += part.wide;
    other += part.other;
    end += char.length;
  }
  if (end >= text.length) return text;
  const start = text.slice(0, end);
  const space = start.lastIndexOf(" ");
  return `${(space > 0 ? start.slice(0, space) : start).trimEnd()}…`;
};

export const callFor = (again: boolean) =>
  again ? "check_mind_yourself (again: true)" : "check_mind_yourself";

/** Lets go what pairings were told of Notes, for a pairing removed or a Note deleted (#3917). */
export function forgetTold(
  versions: Map<string, ToldVersions>,
  gone: (pairingId: string, mindId: string) => boolean,
): void {
  for (const key of versions.keys()) {
    const [pairingId = "", mindId = ""] = key.split("\u0000");
    if (gone(pairingId, mindId)) versions.delete(key);
  }
}

/** Where a piece of a long Passage ends at or before `end`: after a sentence or a space when near. */
export function pieceEnd(text: string, end: number): number {
  if (end >= text.length) return text.length;
  const near = Math.max(0, end - 200);
  for (let at = end; at > near; at--) {
    if (STOPS.has(text[at - 1] ?? "") || /\s/.test(text[at - 1] ?? "")) return at;
  }
  return end;
}

export const clip = (text: string, max: number) =>
  text.length <= max ? text : `${safeSlice(text, max - 1).trimEnd()}…`;

export const joinLeft = (...parts: (string | undefined)[]): string | undefined => {
  const kept = parts.filter((part): part is string => Boolean(part));
  return kept.length > 0 ? kept.join("\n") : undefined;
};

/** A Citation the AI has something to do about: not found, unknown, unchecked, changed, or not attached. */
export const needsLook = (citation: AgentCheckedCitation) =>
  citation.check !== "found" || citation.changed || citation.text !== undefined;

/** A Citation as a result tells it (#3941): its quote to its sentence, a Passage's text to its window. */
export const brief = (citation: AgentCheckedCitation): AgentCheckedCitation => ({
  ...citation,
  quote: citation.quote === null ? null : clip(citation.quote, READY_QUOTE_CHARS),
  ...(citation.text !== undefined && { text: clip(citation.text, PASSAGE_CHARS + 200) }),
});

/** A text's sentences, each trimmed, line by line: a heading or list item is one of its own. */
export const sentencesOf = (text: string): string[] =>
  sentenceSpansOf(text).map((each) => each.text);

/** Folders in the order of their paths: each right after the one it is inside. */
export function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) {
    const order = (a[at] ?? "").localeCompare(b[at] ?? "");
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** Long enough to be a claim: four words, or ten Chinese characters. */
function makesAClaim(sentence: string): boolean {
  const han = sentence.match(HAN)?.length ?? 0;
  if (han >= 10) return true;
  return sentence.split(/\s+/).filter((word) => /\p{L}|\p{N}/u.test(word)).length >= 4;
}

/**
 * The sentence of a Passage that holds the most of the search's words; on a tie the one that holds
 * the most of `around`, the words the search stands under, then the first. When
 * only a heading or another short line holds one, that line, so the result is placed where it is.
 */
export function bestSentence(
  text: string,
  terms: readonly string[],
  around: readonly string[] = [],
): string | null {
  const sentences = sentencesOf(text);
  let best: string | null = null;
  let bestScore = -1;
  let bestAround = -1;
  for (const sentence of sentences) {
    if (!makesAClaim(sentence)) continue;
    const score = matchingTerms(terms, sentence).length;
    if (score < bestScore) continue;
    const scoreAround = matchingTerms(around, sentence).length;
    if (score > bestScore || scoreAround > bestAround) {
      best = sentence;
      bestScore = score;
      bestAround = scoreAround;
    }
  }
  if (bestScore <= 0) {
    best = sentences.find((sentence) => matchingTerms(terms, sentence).length > 0) ?? best;
  }
  return best === null ? null : clip(best, READY_QUOTE_CHARS).replace(/…$/, "");
}

/**
 * The sentences of `texts` that make a claim with no Citation `counts`, returning at most
 * `MAX_UNCITED` and how many more were omitted. Headings and table rows aren't claims of their own.
 */
export function uncitedIn(
  texts: readonly string[],
  counts: (token: string) => boolean,
): { listed: string[]; more: number } {
  const CITED = "\u0000";
  const all = texts
    .flatMap((each) =>
      sentencesOf(
        marksBeforeTheirStop(
          citationMarks(
            each
              .replace(/^#{1,6}\s.*$/gm, "")
              .replace(/^\s*\|.*$/gm, "")
              .replace(/^\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])?\s+/gm, ""),
            counts,
            CITED,
          ),
          CITED,
        ),
      ),
    )
    .filter((sentence) => !sentence.includes(CITED) && makesAClaim(sentence));
  return {
    listed: all.slice(0, MAX_UNCITED).map((sentence) => clip(sentence, 200)),
    more: Math.max(0, all.length - MAX_UNCITED),
  };
}

/**
 * A draft's words without its pictures, its charts' blocks and its tabs' titles, which make no
 * claim to cite.
 */
export function proseOf(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of holdPictures(openTabs(text)).text.replace(HELD_PICTURE, "").split("\n")) {
    if (fence !== null) {
      const trimmed = line.trim();
      if (trimmed.startsWith(fence) && trimmed.replaceAll(fence[0] ?? "", "") === "") fence = null;
      continue;
    }
    const opens = /^ {0,3}(`{3,}|~{3,})[ \t]*(\S*)/.exec(line);
    if (opens?.[1] && (opens[2] === CHART_FENCE || opens[2] === TAB_FENCE)) fence = opens[1];
    else kept.push(line);
  }
  return kept.join("\n");
}

/**
 * A new Note's Blocks under its title, as a Note written in the window is named by its title
 * heading, so the name follows the heading whoever changes it (#3378). A text that begins with a
 * heading 1, or with a heading in the words of `title`, keeps it as its title; any other gets
 * `title` as its heading above it, as the page shows no title of its own (#3466). A text in tabs
 * begins inside its first, and so does a title heading written above it (#3414). `named`: the
 * Note takes `title` as its own name, its heading being in other words.
 */
export function underItsTitle(
  title: string,
  made: readonly NodeJSON[],
): { nodes: NodeJSON[]; named: boolean } {
  const [above, start] = made;
  const nodes =
    above?.type === "heading" && above.attrs?.level === 1 && start?.type === NOTE_TAB_NODE
      ? [start, above, ...made.slice(2)]
      : [...made];
  const opens = nodes[0]?.type === NOTE_TAB_NODE ? 1 : 0;
  const first = nodes[opens];
  const ownHeading = first?.type === "heading";
  const titleHeading = ownHeading && first.attrs?.level === 1 && (first.content?.length ?? 0) > 0;
  const titled =
    titleHeading ||
    (ownHeading &&
      comparableName((first.content ?? []).map((each) => each.text ?? "").join("")) ===
        comparableName(title));
  const heading: NodeJSON = {
    type: "heading",
    attrs: { level: 1 },
    content: [{ type: "text", text: title, marks: [{ type: GENERATED_MARK }] }],
  };
  return {
    nodes: titled ? nodes : [...nodes.slice(0, opens), heading, ...nodes.slice(opens)],
    named: titled && !titleHeading,
  };
}

/**
 * `text` with each token that `counts` as `mark`, and each that doesn't gone, each with the spaces
 * before it, as the sentence reads without it.
 */
function citationMarks(text: string, counts: (token: string) => boolean, mark: string): string {
  let out = "";
  let at = 0;
  for (const match of text.matchAll(CITATION_TOKEN)) {
    let end = match.index;
    while (end > at && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
    out += text.slice(at, end) + (counts(match[1] ?? "") ? mark : "");
    at = match.index + match[0].length;
  }
  return out + text.slice(at);
}

/**
 * `text` with each `mark` written after a sentence's full stop moved before it: a Citation there
 * cites that sentence, not the next.
 */
function marksBeforeTheirStop(text: string, mark: string): string {
  let out = "";
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    if (!STOPS.has(text.charAt(at))) {
      at++;
      continue;
    }
    let end = at;
    while (STOPS.has(text.charAt(end))) end++;
    while (CLOSERS.has(text.charAt(end))) end++;
    let marked = end;
    while (marked < text.length && text.charAt(marked) === mark) marked++;
    if (marked > end) {
      out += text.slice(copied, at) + text.slice(end, marked) + text.slice(at, end);
      copied = marked;
    }
    at = marked;
  }
  return out + text.slice(copied);
}

/** Notes as `list_minds` lists them: the latest changed first. */
export const newestFirst = (minds: readonly Mind[]): Mind[] =>
  [...minds].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** A Note's name as the User's line may give it: without its quotation marks or case. */
export const comparableName = (name: string) =>
  name
    .normalize("NFC")
    .trim()
    .replace(/^["“”'‘’「」『』]+|["“”'‘’「」『』]+$/gu, "")
    .trim()
    .toLocaleLowerCase();
