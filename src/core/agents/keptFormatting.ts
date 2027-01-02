/**
 * Carries formatting (link, highlight, underline, text colour, inline code, comments) and User
 * ownership onto unchanged words across every rewrite shape, using the same word-diff (`diffSteps`)
 * that in-place rewrites use. Per output paragraph/item/cell, ownership follows `REWRITTEN_SHARE`
 * (mostly rewritten => AI text, while keeping word-level formatting); lone spaces/punctuation
 * between AI words never become User text or capture comments, and each source word occurrence is
 * consumed at most once via `used`.
 */
import { INLINE_CODE_MARK } from "../../shared/aiText";
import { keyedMarkOf } from "../../shared/markKeys";
import {
  CLAIM_CHECK_MARK,
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
} from "../api";
import { diffSteps, type KeepsLater, REWRITTEN_SHARE } from "../proposals/diff";
import { cutAtRaised, isRaised } from "../raisedDigits";

type Attributes = Record<string, unknown>;

export interface FormattingOldToken {
  key: string;
  text?: string;
  attributes?: Attributes;
  node?: { name: string; attributes: Record<string, unknown> };
}

export interface FormattingNewToken {
  key: string;
  text?: string;
  marks?: Attributes;
  look?: { bold?: true; italic?: true; strike?: true };
  kept?: true;
  node?: { name: string; attributes: Record<string, unknown> };
}

export const EMPHASIS_MARKS: ReadonlySet<string> = new Set(["bold", "italic", "strike"]);
export const BLOCK_SEP = "\u0000\u0001sep";
const WORD_RE = /[\p{L}\p{N}]/u;
const SPACE_RE = /^\s+$/;

export const hasEmphasis = (attributes: Attributes | undefined): boolean =>
  Boolean(attributes && Object.keys(attributes).some((key) => EMPHASIS_MARKS.has(key)));

export const isWordText = (text: string | undefined): boolean =>
  text !== undefined && WORD_RE.test(text);
export const sameVal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sameAttrs = (a: Attributes, b: Attributes): boolean => sameVal(a, b);

export function keepsLaterOf(old: readonly FormattingOldToken[]): KeepsLater {
  const marks = (at: number) => old[at]?.attributes ?? {};
  const count = (at: number) => Object.keys(marks(at)).length;
  return (early, late) => {
    if (sameAttrs(marks(early), marks(late))) return false;
    const earlyCut = sameAttrs(marks(early), marks(early + 1));
    const lateCut = sameAttrs(marks(late), marks(late - 1));
    return earlyCut === lateCut ? count(early) > count(late) : earlyCut;
  };
}

/**
 * Attributes carried from an unchanged old token: everything except Proposal marks, `KEPT_USER_MARK`,
 * Check marks (unless `keepChecks`), emphasis (unless `keepEmphasis`), and redundant vertical marks
 * on already-raised Unicode digits (`²`, `₂`).
 */
function keptBaseMarks(
  attributes: Attributes | undefined,
  keepEmphasis: boolean,
  text?: string,
  keepChecks = false,
): Attributes {
  const raised = isRaised(text);
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const keyed = keyedMarkOf(key);
    if (
      key === KEPT_USER_MARK ||
      keyed === PROPOSAL_INSERT_MARK ||
      keyed === PROPOSAL_DELETE_MARK ||
      (!keepChecks && keyed === CLAIM_CHECK_MARK)
    ) {
      continue;
    }
    if (!keepEmphasis && EMPHASIS_MARKS.has(key)) continue;
    if (raised && (key === SUPERSCRIPT_MARK || key === SUBSCRIPT_MARK)) continue;
    out[key] = value;
  }
  return out;
}

export const wordsOf = (text: string, splitWords: (s: string) => string[]): string[] =>
  cutAtRaised(text).flatMap((part) => (isRaised(part) ? [part] : splitWords(part)));

const isMostlyRewritten = (words: number, matched: number): boolean =>
  words === 0 || words - matched >= words * REWRITTEN_SHARE;

export interface GroupSlot {
  key?: string;
  text?: string;
  matched?: FormattingOldToken;
  matchedIndex?: number;
  isWord: boolean;
  keptUser: boolean;
  wordMarks?: Attributes;
}

/** Matches word tokens across `perGroup` against `available` word tokens so spaces never outvote words. */
export function matchWordSlots(
  available: readonly FormattingOldToken[],
  perGroup: readonly (readonly GroupSlot[])[],
): void {
  const oldWords: { index: number; token: FormattingOldToken }[] = [];
  for (let i = 0; i < available.length; i++) {
    const token = available[i];
    if (token && !token.node && isWordText(token.text)) oldWords.push({ index: i, token });
  }
  if (oldWords.length === 0) return;
  const newWords: { key: string; slot: GroupSlot | null }[] = [];
  for (let g = 0; g < perGroup.length; g++) {
    if (g > 0) newWords.push({ key: BLOCK_SEP, slot: null });
    for (const slot of perGroup[g] ?? []) {
      if (slot.isWord && slot.key !== undefined) newWords.push({ key: slot.key, slot });
    }
  }
  if (newWords.length === 0) return;
  const steps = diffSteps(
    oldWords.map((w) => w.token.key),
    newWords.map((w) => w.key),
    undefined,
    keepsLaterOf(oldWords.map((w) => w.token)),
  );
  let oldAt = 0;
  let newAt = 0;
  for (const step of steps) {
    if (step === "equal") {
      const was = oldWords[oldAt];
      const entry = newWords[newAt];
      if (was && entry?.slot) {
        entry.slot.matched = was.token;
        entry.slot.matchedIndex = was.index;
      }
      oldAt += 1;
      newAt += 1;
    } else if (step === "delete") oldAt += 1;
    else newAt += 1;
  }
}

function neighborWords(slots: readonly GroupSlot[], index: number) {
  let prev: GroupSlot | undefined;
  for (let i = index - 1; i >= 0; i--)
    if (slots[i]?.isWord) {
      prev = slots[i];
      break;
    }
  let next: GroupSlot | undefined;
  for (let i = index + 1; i < slots.length; i++)
    if (slots[i]?.isWord) {
      next = slots[i];
      break;
    }
  return { prev, next };
}

/** Filters marks on a space/punctuation token so lone spaces never steal comments or links. */
function nonWordCarriedMarks(
  base: Attributes,
  text: string,
  prev: GroupSlot | undefined,
  next: GroupSlot | undefined,
  attachedToNext = false,
): Attributes {
  const space = SPACE_RE.test(text);
  const out: Attributes = {};
  for (const [key, value] of Object.entries(base)) {
    if (key === GENERATED_MARK) continue;
    const inPrev =
      prev?.wordMarks !== undefined && key in prev.wordMarks && sameVal(prev.wordMarks[key], value);
    const inNext =
      next?.wordMarks !== undefined && key in next.wordMarks && sameVal(next.wordMarks[key], value);
    if (space ? inPrev && inNext : attachedToNext ? inNext : inPrev || (!prev && inNext))
      out[key] = value;
  }
  return out;
}

/** Decides per-group ownership (`REWRITTEN_SHARE`) and filters non-word spaces/signs cleanly. */
export function resolveGroupMatches(
  slots: GroupSlot[],
  available: readonly FormattingOldToken[],
  keepEmphasis: boolean,
  keepChecks: boolean,
  used?: Set<FormattingOldToken>,
): (Attributes | null)[] {
  let words = 0;
  let matchedWords = 0;
  for (const slot of slots) {
    if (!slot.isWord) continue;
    words += 1;
    if (slot.matched) matchedWords += 1;
  }
  const rewritten = isMostlyRewritten(words, matchedWords);
  const result: (Attributes | null)[] = slots.map(() => null);
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot?.isWord || !slot.matched) continue;
    const base = keptBaseMarks(slot.matched.attributes, keepEmphasis, slot.text, keepChecks);
    slot.wordMarks = base;
    const userOwned = !rewritten && !(GENERATED_MARK in base);
    slot.keptUser = userOwned;
    const marks: Attributes = { ...base };
    if (userOwned) marks[KEPT_USER_MARK] = {};
    else marks[GENERATED_MARK] = {};
    result[i] = marks;
    used?.add(slot.matched);
  }
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot || slot.isWord || slot.text === undefined) continue;
    const { prev, next } = neighborWords(slots, i);
    const adjAfter =
      prev?.matchedIndex !== undefined ? available[prev.matchedIndex + 1] : undefined;
    const adjBefore =
      next?.matchedIndex !== undefined && next.matchedIndex > 0
        ? available[next.matchedIndex - 1]
        : undefined;
    const attachedAfter = Boolean(adjAfter && !adjAfter.node && adjAfter.key === slot.key);
    const attachedBefore =
      !attachedAfter && Boolean(adjBefore && !adjBefore.node && adjBefore.key === slot.key);
    const oldToken = attachedAfter ? adjAfter : attachedBefore ? adjBefore : undefined;
    const base = oldToken
      ? keptBaseMarks(oldToken.attributes, keepEmphasis, slot.text, keepChecks)
      : { ...(prev?.wordMarks ?? {}), ...(next?.wordMarks ?? {}) };
    const marks = nonWordCarriedMarks(base, slot.text, prev, next, attachedBefore);
    const userOwned =
      !rewritten &&
      !(oldToken && GENERATED_MARK in base) &&
      (Boolean(prev?.keptUser) || Boolean(next?.keptUser)) &&
      !(prev && !prev.keptUser && next && !next.keptUser);
    if (userOwned) marks[KEPT_USER_MARK] = {};
    else if (Object.keys(marks).length > 0) marks[GENERATED_MARK] = {};
    if (userOwned || Object.keys(marks).length > 0) {
      result[i] = marks;
      if (oldToken) used?.add(oldToken);
    }
  }
  return result;
}

/** Reserves `oldTokens` matched by `newTokens` in `used` so sibling additions cannot reuse them. */
export function reserveMatchedOldTokens(
  oldTokens: readonly FormattingOldToken[],
  newTokens: readonly { key: string; text?: string; node?: unknown }[],
  used: Set<FormattingOldToken>,
): void {
  const available = oldTokens.filter((t) => !used.has(t));
  if (available.length === 0 || newTokens.length === 0) return;
  const slots: GroupSlot[] = newTokens.map((t) => ({
    key: t.key,
    text: t.text,
    isWord: !t.node && isWordText(t.text),
    keptUser: false,
  }));
  matchWordSlots(available, [slots]);
  for (const slot of slots) if (slot.matched) used.add(slot.matched);
}

/**
 * Carries kept marks and User ownership from `oldTokens` onto unchanged tokens across `groups`
 * in one shared diff pass, deciding ownership per group by `REWRITTEN_SHARE`.
 */
export function carryKeptFormattingInTokens<T extends FormattingNewToken>(
  oldTokens: readonly FormattingOldToken[],
  groups: readonly (readonly T[])[],
  keepEmphasis = false,
  options?: { keepChecks?: boolean; used?: Set<FormattingOldToken> },
): T[][] {
  const available = options?.used ? oldTokens.filter((t) => !options.used?.has(t)) : oldTokens;
  if (available.length === 0 || groups.every((group) => group.length === 0)) {
    return groups.map((group) => [...group]);
  }
  const cloned = groups.map((group) => group.map((token) => ({ ...token })));
  const perGroup: GroupSlot[][] = cloned.map((group) =>
    group.map((t) => ({
      key: t.key,
      text: t.text,
      isWord: !t.node && isWordText(t.text),
      keptUser: false,
    })),
  );
  matchWordSlots(available, perGroup);
  for (let g = 0; g < cloned.length; g++) {
    const group = cloned[g];
    const slots = perGroup[g];
    if (!group || !slots) continue;
    const resolved = resolveGroupMatches(
      slots,
      available,
      keepEmphasis,
      options?.keepChecks === true,
      options?.used,
    );
    for (let i = 0; i < group.length; i++) {
      const token = group[i];
      const marks = resolved[i];
      if (!token || !marks) continue;
      const merged: Attributes = { ...marks, ...(token.marks ?? {}) };
      if (KEPT_USER_MARK in marks) delete merged[GENERATED_MARK];
      const next: T = { ...token, marks: merged, kept: true as const };
      if (INLINE_CODE_MARK in merged) {
        for (const emphasis of EMPHASIS_MARKS) delete merged[emphasis];
        if (next.look) next.look = {};
      }
      group[i] = next;
    }
  }
  return cloned;
}
