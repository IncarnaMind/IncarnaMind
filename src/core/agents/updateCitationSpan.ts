import { plainSpaces } from "../../shared/plainSpaces";
import { isRecord } from "../../shared/record";
import { emphasisOf, withoutEmphasisEscapes } from "../answers/markdown";
import { unescapeNames, unescapeOpening } from "../edits/prompt";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { type BlockRead, type CitationInfo, stripBracketJoiners } from "./updateCitationBlockRead";

const HANDLE_PREFIX = /^\[(?:cite|kept|note|figure)?:/;
const MAX_REPLACES_CHARS = 64_000;

function stripNoteHandles(text: string): string {
  let out = "";
  let slashes = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at);
    if (char === "\\") {
      slashes++;
      out += char;
      continue;
    }
    if (char === "[" && slashes % 2 === 0 && HANDLE_PREFIX.test(text.slice(at, at + 8))) {
      const close = text.indexOf("]", at + 1);
      if (close !== -1) {
        at = close;
        slashes = 0;
        continue;
      }
    }
    slashes = 0;
    out += char;
  }
  return out;
}

/**
 * Carries the words a `propose_changes` call says it replaces onto the Update-the-sentence target,
 * so a sentence the app split at an abbreviation can still be rewritten whole (#4637).
 */
export function withNamedWords(
  purpose: NoteRequestPurpose | undefined,
  changes: unknown,
): NoteRequestPurpose | undefined {
  if (purpose?.kind !== "update-citation" || !purpose.target || !Array.isArray(changes)) {
    return purpose;
  }
  const named = changes.flatMap((change) =>
    isRecord(change) && typeof change.replaces === "string" ? [change.replaces] : [],
  );
  const [replaces] = named;
  if (named.length !== 1 || replaces === undefined) return purpose;
  return { ...purpose, target: { ...purpose.target, replaces } };
}

const ESCAPED = /[\\`*_~[\]$<&=|]/;

/** The words as read_mind's Markdown shows them, as text: escapes undone, emphasis marks out. */
function withoutMarks(words: string): string {
  let text = "";
  for (let at = 0; at < words.length; at++) {
    const char = words.charAt(at);
    const next = words.charAt(at + 1);
    if (char === "`") {
      const close = words.indexOf("`", at + 1);
      if (close !== -1) {
        text += words.slice(at + 1, close);
        at = close;
        continue;
      }
    }
    if (char === "\\" && ESCAPED.test(next)) {
      text += next;
      at++;
    } else if (char === "=" && next === "=") {
      at++;
    } else if (!"*_`~".includes(char)) {
      text += char;
    }
  }
  return text;
}

function plainOf(words: string): string {
  const unescaped = unescapeOpening(unescapeNames(words));
  return emphasisOf(unescaped)?.plain ?? withoutEmphasisEscapes(unescaped);
}

/**
 * The Block's prose before and after the named words, as given or as text without read_mind's
 * marks, or `null` unless they stand exactly once and `holdsTarget` says they hold the Citation's
 * place; then the app's own sentence applies.
 */
function namedAffixCandidates(
  prose: string,
  replaces: string,
  holdsTarget: (start: number, end: number) => boolean,
  shown = prose,
  proseOffsets?: readonly number[],
): { before: string; after: string }[] {
  if (replaces.length > MAX_REPLACES_CHARS) return [];
  const given = stripBracketJoiners(stripNoteHandles(replaces));
  const unescaped = unescapeOpening(unescapeNames(given));
  const candidates = [
    ...new Set([given, plainOf(given), withoutMarks(unescaped)].map(plainSpaces)),
  ];
  const matchIn = (
    haystack: string,
    toProse: (index: number) => number,
  ): { before: string; after: string } | null => {
    const plain = plainSpaces(haystack);
    for (const words of candidates) {
      if (words.trim() === "") continue;
      const start = plain.indexOf(words);
      if (start === -1 || plain.indexOf(words, start + 1) !== -1) continue;
      const pStart = toProse(start);
      const pEnd = toProse(start + words.length);
      if (holdsTarget(pStart, pEnd)) {
        return { before: prose.slice(0, pStart), after: prose.slice(pEnd) };
      }
    }
    return null;
  };
  const out: { before: string; after: string }[] = [];
  if (shown !== prose && proseOffsets) {
    const matched = matchIn(shown, (idx) => proseOffsets[idx] ?? prose.length);
    if (matched) out.push(matched);
  }
  const proseMatch = matchIn(prose, (idx) => idx);
  if (
    proseMatch &&
    !out.some((each) => each.before === proseMatch.before && each.after === proseMatch.after)
  ) {
    out.push(proseMatch);
  }
  return out;
}

export const hasAffixes = (prose: string, before: string, after: string): boolean =>
  prose.startsWith(before) && prose.endsWith(after) && prose.length >= before.length + after.length;

export function citationBelongsToSpan(
  cite: CitationInfo,
  start: number,
  end: number,
  leadingStart: boolean,
): boolean {
  return (leadingStart ? cite.offset >= start : cite.offset > start) && cite.offset <= end;
}

function holdsTarget(
  state: BlockRead,
  guard: UpdateCitationTarget,
  start: number,
  end: number,
): boolean {
  const leading = start === 0 || state.prose[start - 1] === "\n";
  return state.citations.some(
    (cite) =>
      citationBelongsToSpan(cite, start, end, leading) &&
      (guard.citationId
        ? cite.id === guard.citationId
        : cite.documentId === guard.documentId && cite.contentHash !== guard.newContentHash),
  );
}

/** The cited Block's prose before and after the app's own sentence around the Citation. */
export function sentenceAffixes(
  beforeState: BlockRead,
  guard: UpdateCitationTarget,
): { before: string; after: string } | null {
  const expectedBefore = stripBracketJoiners(guard.before);
  const expectedSentence = stripBracketJoiners(guard.sentence);
  const expectedAfter = stripBracketJoiners(guard.after);
  if (
    !guard.beforeClipped &&
    !guard.afterClipped &&
    hasAffixes(beforeState.prose, expectedBefore, expectedAfter)
  ) {
    return { before: expectedBefore, after: expectedAfter };
  }
  if (expectedSentence === "") return null;
  const allMatches: number[] = [];
  const anchored: number[] = [];
  let from = 0;
  while (from <= beforeState.prose.length - expectedSentence.length) {
    const idx = beforeState.prose.indexOf(expectedSentence, from);
    if (idx === -1) break;
    allMatches.push(idx);
    const beforeOk =
      !guard.beforeClipped || beforeState.prose.slice(0, idx).endsWith(expectedBefore);
    const afterOk =
      !guard.afterClipped ||
      beforeState.prose.slice(idx + expectedSentence.length).startsWith(expectedAfter);
    if (beforeOk && afterOk) anchored.push(idx);
    from = idx + 1;
  }
  // Always validate that the matched sentence still carries the original target Citation
  // (even when only one text match remains, so deleting the cited copy can't redirect to another).
  const byIdentity = (list: readonly number[]) =>
    list.filter((idx) => holdsTarget(beforeState, guard, idx, idx + expectedSentence.length));
  let matched = byIdentity(anchored);
  if (matched.length === 0 && (guard.beforeClipped || guard.afterClipped) && guard.citationId) {
    matched = byIdentity(allMatches);
  }
  if (matched.length !== 1) return null;
  const idx = matched[0];
  if (idx === undefined) return null;
  return {
    before: beforeState.prose.slice(0, idx),
    after: beforeState.prose.slice(idx + expectedSentence.length),
  };
}

/** Candidate prose affixes for the words the program said its Update replaces (displayed first, then prose). */
export function namedWordsCandidates(
  state: BlockRead,
  target: UpdateCitationTarget,
): { before: string; after: string }[] {
  return target.replaces === undefined
    ? []
    : namedAffixCandidates(
        state.prose,
        target.replaces,
        (start, end) => holdsTarget(state, target, start, end),
        state.shown,
        state.proseOffsets,
      );
}

/** The cited Block's prose before and after the words the program said its Update replaces. */
export function namedWordsAffixes(
  state: BlockRead,
  target: UpdateCitationTarget,
): { before: string; after: string } | null {
  return namedWordsCandidates(state, target)[0] ?? null;
}
