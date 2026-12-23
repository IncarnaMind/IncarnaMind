/**
 * Where the change the User's own AI gave with a sentence's check can be written in the Note as it
 * is (#3715): a test of the document alone, which the card, ⌘K and Accept ask through `ownChange`.
 */
import type { EditorState } from "@tiptap/pm/state";
import {
  type ClaimChange,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
} from "../../../core/api";
import { diffSteps, hunksOf, splitWords } from "../../../core/proposals/diff";
import { readClaimChange } from "../../../shared/claimChange";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { askedWords, sameWords } from "../../../shared/raisedWords";
import { INLINE_NODE } from "../../../shared/sentences";
import { placeInSentence, type ShownClaim } from "./claimChecks";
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
  /** A change waiting for the User covers the words. */
  | "review"
  /** An edit runs in the Note. */
  | "editing"
  /** A check runs in the Note. */
  | "checking";

export type PlacedChange =
  | { ok: true; change: ClaimChange; edits: ChangeEdit[] }
  | { ok: false; why: ChangeRefused };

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
  const change = readClaimChange(claim.check.change);
  if (!change || !changeStands(claim)) return refused("none");
  const now = wordsNow(claim.sentence);
  // The check was asked 10², which the text holds as "102": found in the one, placed in the other.
  const { text } = now;
  const asked = askedWords(now);
  const at = asked.indexOf(change.replace);
  if (!sameWords(claim.check, now) || at < 0 || at !== asked.lastIndexOf(change.replace))
    return refused("changed");
  if (!placeInSentence(state, claim, { from: at, to: at + change.replace.length }))
    return refused("changed");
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
      const place = placeInSentence(state, claim, { from, to });
      if (
        !place ||
        state.doc.textBetween(place.from, place.to, "\n", INLINE_NODE) !== text.slice(from, to)
      )
        return refused("inside");
      if (underReview(state, place.from, place.to)) return refused("review");
      edits.push({ ...place, text: words });
      continue;
    }
    const near =
      from > 0
        ? placeInSentence(state, claim, { from: from - 1, to: from })
        : placeInSentence(state, claim, { from, to: from + 1 });
    if (!near) return refused("inside");
    const point = from > 0 ? near.to : near.from;
    if (underReview(state, point, point)) return refused("review");
    edits.push({ from: point, to: point, text: words });
  }
  return edits.length > 0 ? { ok: true, change, edits } : refused("none");
}
