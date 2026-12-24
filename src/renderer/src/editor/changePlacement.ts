/**
 * Where the change the User's own AI gave with a sentence's check can be written in the Note as it
 * is (#3715): a test of the document alone, which the card, ⌘K and Accept ask through `ownChange`.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  type ClaimChange,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
  WORD_ATOM_NODE,
} from "../../../core/api";
import { diffSteps, hunksOf, splitWords } from "../../../core/proposals/diff";
import { readClaimChange } from "../../../shared/claimChange";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { askedWords, sameWords } from "../../../shared/raisedWords";
import { INLINE_NODE } from "../../../shared/sentences";
import { isDropDown, readWordAtom } from "../../../shared/wordFiles";
import { claimPlaces, placeInSentence, type ShownClaim } from "./claimChecks";
import { changeInRow, type PlacedCell } from "./rowResults";
import { wordsNow } from "./saidWords";

/**
 * Whether a change waiting for review covers these words: someone's tracked change from Word, or
 * one asked for. Writing over it would drop it unreviewed. `counts` narrows which.
 */
export function underReview(
  state: Pick<EditorState, "doc">,
  from: number,
  to: number,
  counts = (_change: ProposalRef | null) => true,
): boolean {
  const waits = (attribute: unknown) => {
    const change = readProposalAttribute(attribute);
    return change !== null && counts(change);
  };
  const $from = state.doc.resolve(from);
  for (let depth = $from.depth; depth > 0; depth--) {
    if (waits($from.node(depth).attrs[PROPOSAL_ATTRIBUTE])) return true;
  }
  let found = false;
  state.doc.nodesBetween(from, to, (node) => {
    found ||=
      waits(node.attrs[PROPOSAL_ATTRIBUTE]) ||
      node.marks.some(
        ({ type, attrs }) =>
          (type.name === PROPOSAL_INSERT_MARK || type.name === PROPOSAL_DELETE_MARK) &&
          counts(readProposalRef(attrs)),
      );
    return !found;
  });
  return found;
}

/** One run of the change: the words from `from` to `to` in the Note, written as `text`. */
export interface ChangeEdit {
  from: number;
  to: number;
  text: string;
}

/** Why a change can't be made now. */
export type ChangeRefused =
  /** The check gives none, or none this sentence's card makes. */
  | "none"
  /** The sentence's words aren't the ones checked, or the words to change aren't there once. */
  | "changed"
  /** A Citation or a worked-out figure stands inside words the change takes out. */
  | "inside"
  /** The words are a drop-down's, which only Word can choose in (#5137). */
  | "choice"
  /** A change waiting for the User covers the words. */
  | "review"
  /** An edit runs in the Note. */
  | "editing"
  /** A check runs in the Note. */
  | "checking";

export type PlacedChange =
  | { ok: true; change: ClaimChange; edits: ChangeEdit[] }
  | { ok: false; why: ChangeRefused; change?: ClaimChange };

export const refused = (why: ChangeRefused): PlacedChange => ({ ok: false, why });

/** Whether a result still says what its check's change corrects: one that needs a look, not its writer's own view. */
export const changeStands = ({ kind, shown, check }: ShownClaim): boolean =>
  kind !== "chart" &&
  (shown.state === "contradicted" || shown.state === "unsupported") &&
  check.unsupported?.word !== "own-view";

/** Where each token of `tokens` starts in their text, and where the last ends. */
function offsetsOf(tokens: readonly string[]): number[] {
  const offsets = [0];
  for (const token of tokens) offsets.push((offsets.at(-1) ?? 0) + token.length);
  return offsets;
}

/** White space alone, as a run of it reads to the change: any two stretches of it alike. */
const WHITE = /^\s*$/u;
const asRead = (token: string) => (WHITE.test(token) ? " " : token);

/** A cell's words as a sentence to change, where they are one paragraph's. */
function wordsOfCell({
  node,
  pos: cellPos,
}: Pick<PlacedCell, "node" | "pos">): ShownClaim["sentence"] | null {
  const paragraphs = node.children.filter(({ content }) => content.size > 0);
  const [paragraph] = paragraphs;
  if (!paragraph?.inlineContent || paragraphs.length > 1) return null;
  const before = node.children.slice(0, node.children.indexOf(paragraph));
  const pos = cellPos + 1 + before.reduce((size, each) => size + each.nodeSize, 0);
  const { text, said, starts, ends } = claimPlaces(paragraph, pos);
  const [from, to] = [starts[0], ends.at(-1)];
  return typeof from === "number" && typeof to === "number" ? { from, to, text, said } : null;
}

function holdsDropDown(doc: ProseMirrorNode, { from, to }: { from: number; to: number }): boolean {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    found ||= node.type.name === WORD_ATOM_NODE && isDropDown(readWordAtom(node.attrs));
    return !found;
  });
  return found;
}

/**
 * Where the change of `claim`'s check is written in the document as it is: one edit per run of
 * words it changes, word by word as a change waiting in the Note is drawn, so every Citation and
 * worked-out figure between them stays exactly where it is. White space is no change on its own:
 * the sentence's text keeps the spaces around a Citation it leaves out, which an AI may write as
 * one, so the Note keeps its own spacing. Words added between two kept ones go right after the
 * one before, ahead of a Citation that follows it. Refused where a run it takes out holds a
 * Citation or figure, as writing over it would delete it.
 */
export function placeChange(state: EditorState, claim: ShownClaim): PlacedChange {
  const given = readClaimChange(claim.check.change);
  if (!given || !changeStands(claim)) return refused("none");
  if (!sameWords(claim.check, wordsNow(claim.sentence))) return refused("changed");
  const inRow = changeInRow(state.doc, claim, given);
  if (inRow === "nowhere") return refused("changed");
  const sentence = inRow ? wordsOfCell(inRow) : claim.sentence;
  if (!sentence) return refused("changed");
  const change = inRow?.change ?? given;
  const now = wordsNow(sentence);
  // The check was asked 10², which the text holds as "102": found in the one, placed in the other.
  const { text } = now;
  const asked = askedWords(now);
  const at = asked.indexOf(change.replace);
  if (at < 0 || at !== asked.lastIndexOf(change.replace)) return refused("changed");
  const placeOf = (from: number, to: number) => placeInSentence(state, { sentence }, { from, to });
  const whole = placeOf(at, at + change.replace.length);
  if (!whole) return refused("changed");
  const inside = (): PlacedChange =>
    holdsDropDown(state.doc, whole) ? { ok: false, why: "choice", change } : refused("inside");
  const old = splitWords(change.replace);
  const written = splitWords(change.with);
  const oldAt = offsetsOf(old);
  const writtenAt = offsetsOf(written);
  const edits: ChangeEdit[] = [];
  for (const hunk of hunksOf(diffSteps(old.map(asRead), written.map(asRead)), () => false)) {
    const from = at + (oldAt[hunk.oldFrom] ?? 0);
    const to = at + (oldAt[hunk.oldTo] ?? 0);
    const words = change.with.slice(writtenAt[hunk.newFrom] ?? 0, writtenAt[hunk.newTo] ?? 0);
    if (WHITE.test(text.slice(from, to)) && WHITE.test(words)) continue;
    if (from < to) {
      const place = placeOf(from, to);
      if (
        !place ||
        state.doc.textBetween(place.from, place.to, "\n", INLINE_NODE) !== text.slice(from, to)
      )
        return inside();
      if (underReview(state, place.from, place.to)) return refused("review");
      edits.push({ ...place, text: words });
      continue;
    }
    const near = from > 0 ? placeOf(from - 1, from) : placeOf(from, from + 1);
    if (!near) return inside();
    const point = from > 0 ? near.to : near.from;
    if (underReview(state, point, point)) return refused("review");
    edits.push({ from: point, to: point, text: words });
  }
  return edits.length > 0 ? { ok: true, change, edits } : refused("none");
}
