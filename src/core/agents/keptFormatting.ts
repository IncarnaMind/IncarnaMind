/**
 * Carries formatting (link, highlight, underline, text colour, inline code, comments) and User
 * ownership onto unchanged words across every rewrite shape, using the same word-diff (`diffSteps`)
 * that in-place rewrites use, and picks the closest matching Block when an AI sends a Block back
 * word-for-word or with a small edit beside additions.
 */
import { INLINE_CODE_MARK } from "../../shared/aiText";
import { keyedMarkOf } from "../../shared/markKeys";
import { plainSpaces } from "../../shared/plainSpaces";
import { formattingOf, marksOfRun, type NodeJSON } from "../answers/blocks";
import {
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  GENERATED_MARK,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { diffSteps, type KeepsLater } from "../proposals/diff";
import { cutAtRaised, isRaised } from "../raisedDigits";
import { collectTextblocks } from "./replaceInlineEcho";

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

const EMPHASIS_MARKS: ReadonlySet<string> = new Set(["bold", "italic", "strike"]);
const BLOCK_SEP = "\u0000\u0001sep";

export const hasEmphasis = (attributes: Attributes | undefined): boolean =>
  Boolean(attributes && Object.keys(attributes).some((key) => EMPHASIS_MARKS.has(key)));

const sameAttrs = (a: Attributes, b: Attributes): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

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
 * Attributes carried from an unchanged old token: everything except Proposal marks, Check marks,
 * and bold/italic/strikethrough (which come from what the AI sends in multi-Block rewrites).
 * Keeps `GENERATED_MARK` only when the old word itself was AI text, so User words stay User text.
 */
function keptBaseMarks(attributes: Attributes | undefined, keepEmphasis = false): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const keyed = keyedMarkOf(key);
    if (
      keyed === PROPOSAL_INSERT_MARK ||
      keyed === PROPOSAL_DELETE_MARK ||
      keyed === CLAIM_CHECK_MARK
    ) {
      continue;
    }
    if (!keepEmphasis && EMPHASIS_MARKS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

const wordsOf = (text: string, splitWords: (s: string) => string[]): string[] =>
  cutAtRaised(text).flatMap((part) => (isRaised(part) ? [part] : splitWords(part)));

/**
 * Carries kept marks and User ownership from `oldTokens` onto `"equal"` tokens across `groups`
 * (e.g. split paragraphs, table cells, or a collapsed whole-block hunk) in one shared diff pass.
 * When `keepEmphasis` is true (an in-place rewrite where the AI sent no emphasis and changed words),
 * existing bold/italic/strikethrough are kept too; otherwise the AI's `token.look` governs them.
 */
export function carryKeptFormattingInTokens<T extends FormattingNewToken>(
  oldTokens: readonly FormattingOldToken[],
  groups: readonly (readonly T[])[],
  keepEmphasis = false,
): T[][] {
  if (oldTokens.length === 0 || groups.every((group) => group.length === 0)) {
    return groups.map((group) => [...group]);
  }
  const cloned = groups.map((group) => group.map((token) => ({ ...token })));
  const flat: { group: number; index: number; key: string; token: T | null }[] = [];
  for (let g = 0; g < cloned.length; g++) {
    if (g > 0) flat.push({ group: -1, index: -1, key: BLOCK_SEP, token: null });
    const group = cloned[g] ?? [];
    for (let i = 0; i < group.length; i++) {
      const token = group[i];
      if (token) flat.push({ group: g, index: i, key: token.key, token });
    }
  }
  const steps = diffSteps(
    oldTokens.map((token) => token.key),
    flat.map((entry) => entry.key),
    undefined,
    keepsLaterOf(oldTokens),
  );
  let oldAt = 0;
  let newAt = 0;
  for (const step of steps) {
    if (step === "equal") {
      const was = oldTokens[oldAt];
      const entry = flat[newAt];
      if (was && entry?.token && !was.node && !entry.token.node) {
        const base = keptBaseMarks(was.attributes, keepEmphasis);
        const existing = entry.token.marks ?? {};
        const merged: Attributes = { ...base, ...existing };
        // Mark unchanged User words with `{ kept: true }` while waiting so Reject deletes them and
        // Accept strips `GENERATED_MARK` back to User text; existing AI words keep `{}`.
        if (!(GENERATED_MARK in base)) merged[GENERATED_MARK] = { kept: true };
        const next: T = { ...entry.token, marks: merged, kept: true as const };
        if (INLINE_CODE_MARK in merged) {
          for (const emphasis of EMPHASIS_MARKS) delete merged[emphasis];
          if (next.look) next.look = {};
        }
        const group = cloned[entry.group];
        if (group) group[entry.index] = next;
      }
      oldAt += 1;
      newAt += 1;
    } else if (step === "delete") {
      oldAt += 1;
    } else {
      newAt += 1;
    }
  }
  return cloned;
}

interface BlockWordPiece {
  block: number;
  key: string;
  text?: string;
  marks?: Attributes;
  origNode?: NodeJSON;
}

/**
 * Carries kept marks (link, highlight, underline, text colour, code, comments) and User ownership
 * from `oldTokens` onto unchanged words across every textblock of `nodes` (including table cells).
 * Returns the set of comment mark keys already restored on unchanged words.
 */
export function carryKeptFormattingInBlocks(
  nodes: NodeJSON[],
  oldTokens: readonly FormattingOldToken[],
  splitWords: (text: string) => string[],
): Set<string> {
  const restoredComments = new Set<string>();
  if (oldTokens.length === 0) return restoredComments;
  const textblocks = collectTextblocks(nodes, true);
  if (textblocks.length === 0) return restoredComments;

  const flat: BlockWordPiece[] = [];
  for (let b = 0; b < textblocks.length; b++) {
    if (b > 0) flat.push({ block: -1, key: BLOCK_SEP });
    for (const child of textblocks[b]?.content ?? []) {
      if (child.type === "text" && child.text) {
        const attrs = formattingOf(child.marks) ?? {};
        for (const word of wordsOf(child.text, splitWords)) {
          flat.push({ block: b, key: plainSpaces(word), text: word, marks: attrs });
        }
      } else {
        flat.push({ block: b, key: `\u0000node:${child.type}`, origNode: child });
      }
    }
  }

  const steps = diffSteps(
    oldTokens.map((token) => token.key),
    flat.map((piece) => piece.key),
    undefined,
    keepsLaterOf(oldTokens),
  );
  let oldAt = 0;
  let newAt = 0;
  for (const step of steps) {
    if (step === "equal") {
      const was = oldTokens[oldAt];
      const piece = flat[newAt];
      if (was && piece && !was.node && piece.text !== undefined) {
        const base = keptBaseMarks(was.attributes, false);
        const aiMarks = piece.marks ?? {};
        const merged: Attributes = { ...base };
        if (!(GENERATED_MARK in base)) merged[GENERATED_MARK] = { kept: true };
        if (!(INLINE_CODE_MARK in base)) {
          if (INLINE_CODE_MARK in aiMarks) {
            merged[INLINE_CODE_MARK] = aiMarks[INLINE_CODE_MARK];
          } else {
            for (const emphasis of EMPHASIS_MARKS) {
              if (emphasis in aiMarks) merged[emphasis] = aiMarks[emphasis];
            }
          }
        }
        for (const key of Object.keys(base)) {
          if (keyedMarkOf(key) === COMMENT_MARK) restoredComments.add(key);
        }
        piece.marks = merged;
      }
      oldAt += 1;
      newAt += 1;
    } else if (step === "delete") {
      oldAt += 1;
    } else {
      newAt += 1;
    }
  }

  const byBlock: NodeJSON[][] = textblocks.map(() => []);
  for (const piece of flat) {
    if (piece.block < 0) continue;
    const list = byBlock[piece.block];
    if (!list) continue;
    if (piece.origNode) {
      list.push(piece.origNode);
      continue;
    }
    if (piece.text === undefined || piece.text === "") continue;
    const marks = marksOfRun(piece.marks);
    const prev = list.at(-1);
    if (
      prev?.type === "text" &&
      prev.text !== undefined &&
      JSON.stringify(prev.marks ?? []) === JSON.stringify(marks)
    ) {
      prev.text += piece.text;
    } else {
      list.push({ type: "text", text: piece.text, ...(marks.length > 0 && { marks }) });
    }
  }
  for (let b = 0; b < textblocks.length; b++) {
    const block = textblocks[b];
    if (block) block.content = byBlock[b] ?? [];
  }
  return restoredComments;
}

const SKIP_COMMON_MARKS: ReadonlySet<string> = new Set(["link", INLINE_CODE_MARK, GENERATED_MARK]);

/** Marks shared identically by every text token in `tokens`, excluding span-specific marks. */
export function commonMarksOf(tokens: readonly FormattingOldToken[]): Attributes {
  const textTokens = tokens.filter((token) => token.text !== undefined);
  const first = textTokens[0];
  if (!first) return {};
  const out: Attributes = {};
  for (const [key, value] of Object.entries(first.attributes ?? {})) {
    const keyed = keyedMarkOf(key);
    if (
      SKIP_COMMON_MARKS.has(key) ||
      keyed === PROPOSAL_INSERT_MARK ||
      keyed === PROPOSAL_DELETE_MARK ||
      keyed === CLAIM_CHECK_MARK ||
      keyed === COMMENT_MARK
    ) {
      continue;
    }
    const serialized = JSON.stringify(value);
    if (
      textTokens.every(
        (token) =>
          token.attributes !== undefined &&
          key in token.attributes &&
          JSON.stringify(token.attributes[key]) === serialized,
      )
    ) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * When `aligned` has the exact same words as `oldTokens` and no emphasis marks of its own while
 * `oldTokens` carries bold/italic/strike, clears emphasis on non-code text tokens so "remove bold"
 * takes effect instead of no-oping. Returns null when nothing should be cleared.
 */
export function clearEmphasisOnly<
  T extends { key: string; look?: { bold?: true; italic?: true; strike?: true }; node?: unknown },
>(
  oldTokens: readonly { key: string; attributes?: Attributes }[],
  aligned: readonly T[],
  allow: boolean,
): T[] | null {
  if (!allow || aligned.length !== oldTokens.length) return null;
  if (!aligned.every((token, index) => token.key === oldTokens[index]?.key)) return null;
  if (!oldTokens.some((token) => hasEmphasis(token.attributes))) return null;
  return aligned.map((token, index) => {
    const was = oldTokens[index];
    if (token.node || (was?.attributes && INLINE_CODE_MARK in was.attributes)) return token;
    return { ...token, look: {} };
  });
}

/** Carries kept formatting onto unchanged words inside a hunk and from removed sibling paragraphs. */
export function carryHunkFormatting<T extends FormattingNewToken>(
  removed: readonly FormattingOldToken[],
  added: readonly T[],
  keepEmphasis: boolean,
  extraOldTokens?: readonly FormattingOldToken[],
): T[] {
  if (added.length === 0) return [...added];
  let out =
    removed.length > 0
      ? (carryKeptFormattingInTokens(removed, [added], keepEmphasis)[0] ?? [...added])
      : [...added];
  if (!extraOldTokens?.length) return out;
  const idx: number[] = [];
  const unmatched: T[] = [];
  for (let i = 0; i < out.length; i++) {
    const tok = out[i];
    if (tok && !tok.kept && !tok.node) {
      idx.push(i);
      unmatched.push(tok);
    }
  }
  if (unmatched.length === 0) return out;
  const carried = carryKeptFormattingInTokens(extraOldTokens, [unmatched], false)[0] ?? unmatched;
  out = [...out];
  for (let i = 0; i < idx.length; i++) {
    const at = idx[i];
    const tok = carried[i];
    if (at !== undefined && tok) out[at] = tok;
  }
  return out;
}
