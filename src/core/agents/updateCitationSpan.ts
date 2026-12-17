import { isRecord } from "../../shared/record";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { type BlockRead, type CitationInfo, stripBracketJoiners } from "./updateCitationBlockRead";

const NOTE_HANDLE = /\[(?:cite|kept|note|figure)?:[^\]]*\]/g;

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

/**
 * The Block's prose before and after the named words, or `null` unless they stand exactly once
 * and `holdsTarget` says they hold the Citation's place; then the app's own sentence applies.
 */
function namedAffixes(
  prose: string,
  replaces: string,
  holdsTarget: (start: number, end: number) => boolean,
): { before: string; after: string } | null {
  const words = stripBracketJoiners(replaces.replace(NOTE_HANDLE, ""));
  if (words.trim() === "") return null;
  const start = prose.indexOf(words);
  if (start === -1 || prose.indexOf(words, start + 1) !== -1) return null;
  const end = start + words.length;
  if (!holdsTarget(start, end)) return null;
  return { before: prose.slice(0, start), after: prose.slice(end) };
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

function resolveCurrentAffixes(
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

/** The cited Block's prose before and after the sentence an Update replaces: the words the program named, else the app's own sentence. */
export function currentAffixes(
  state: BlockRead,
  target: UpdateCitationTarget,
): { before: string; after: string } | null {
  const named =
    target.replaces === undefined
      ? null
      : namedAffixes(state.prose, target.replaces, (start, end) =>
          holdsTarget(state, target, start, end),
        );
  return named ?? resolveCurrentAffixes(state, target);
}
