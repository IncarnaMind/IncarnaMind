import type { Editor } from "@tiptap/core";
import { create } from "zustand";
import {
  type CheckSentencesResult,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
} from "../../../core/api";
import { storedCheck } from "../../../shared/claimChecks";
import { INLINE_NODE } from "../../../shared/sentences";
import { claimSpansIn, markKeyOf, type ShownClaim, shownClaims } from "./claimChecks";
import { addMarkAllowed, removeOwnMark } from "./figurePlaces";
import { keptPlace } from "./keptPlace";
import { carryWalking } from "./walking";

export type OwnAiNarrowProblem = Extract<CheckSentencesResult, { kind: "own-ai-problem" }>;

export const useOwnAiClaimProblems = create<{
  byMind: Readonly<Record<string, OwnAiNarrowProblem>>;
}>()(() => ({ byMind: {} }));

export function setOwnAiClaimProblem(mindId: string, problem: OwnAiNarrowProblem | null): void {
  useOwnAiClaimProblems.setState((state) => {
    if (problem === null && !(mindId in state.byMind)) return state;
    if (problem !== null && state.byMind[mindId] === problem) return state;
    const next = { ...state.byMind };
    if (problem === null) delete next[mindId];
    else next[mindId] = problem;
    return { byMind: next };
  });
}

let backgroundCheckRunning: (mindId: string) => boolean = () => false;
let onOwnAiProblem: (mindId: string, problem: OwnAiNarrowProblem) => void = () => undefined;

/** Registered by `askToCheck.ts` so `checks.ts` does not pull `store.ts` into pure renderer tests. */
export function setBackgroundCheckRunning(fn: (mindId: string) => boolean): void {
  backgroundCheckRunning = fn;
}

/** Registered by `askToCheck.ts` to surface pre-start own-AI problems when no claim card is open. */
export function setOwnAiProblemReporter(
  fn: (mindId: string, problem: OwnAiNarrowProblem) => void,
): void {
  onOwnAiProblem = fn;
}

export function reportOwnAiNarrowProblem(
  mindId: string,
  followPlace: string | undefined,
  problem: OwnAiNarrowProblem,
): void {
  if (followPlace) setOwnAiClaimProblem(mindId, problem);
  else onOwnAiProblem(mindId, problem);
}

/** Whether either a built-in or background own-AI check is currently running on `mindId`. */
export const isNoteCheckBusy = (
  running: Readonly<Record<string, unknown>>,
  mindId: string,
): boolean => running[mindId] !== undefined || backgroundCheckRunning(mindId);

const waitsForConsent = ({ check }: Pick<ShownClaim, "check">) =>
  check.state === "not-checked" && check.reason === "consent-widened";

/** Ranges to check for `claim`: every sentence of its write still waiting on consent, else `claim` alone. */
export function checkAgainRanges(
  editor: Editor,
  claim: ShownClaim,
): { from: number; to: number }[] {
  if (!waitsForConsent(claim)) return [{ from: claim.from, to: claim.to }];
  return claimSpansIn(editor.state)
    .filter((each) => each.check.request === claim.check.request && waitsForConsent(each))
    .map(({ from, to }) => ({ from, to }));
}

/**
 * Keeps a sentence's open check card attached when a single-sentence check replaces its mark with a
 * new `"checking"` mark id (#4265), unless the User opened another card since the press.
 */
export function followClaimCard(
  editor: Editor,
  place: string | undefined,
  requestId: string,
  setOpen: (place: string, markId: string | null) => void,
  watchOpen?: {
    get(): string | null;
    subscribe(listener: (openId: string | null) => void): () => void;
  },
): (failed: boolean) => void {
  if (!place) return () => undefined;
  const startedOpen = watchOpen?.get() ?? null;
  let followed = false;
  let otherOpened = false;
  const unsubOpen = watchOpen?.subscribe((openId) => {
    if (openId !== null && openId !== startedOpen) otherOpened = true;
  });
  const sync = () => {
    if (followed || otherOpened || editor.isDestroyed) return;
    const nowOpen = watchOpen?.get() ?? null;
    if (nowOpen !== null && nowOpen !== startedOpen) {
      otherOpened = true;
      return;
    }
    const found = shownClaims(editor.state).find((each) => each.check.request === requestId);
    if (!found) return;
    followed = true;
    const markKey = markKeyOf(editor.state, found);
    carryWalking(place, markKey);
    setOpen(place, markKey);
  };
  editor.on("transaction", sync);
  sync();
  return (failed) => {
    editor.off("transaction", sync);
    unsubOpen?.();
    if (failed && !followed && !otherOpened && (!watchOpen || watchOpen.get() === startedOpen)) {
      setOpen(place, null);
    }
  };
}

/** Restores `earlier` on Undo if the sentence still reads as it did before a fix rewrote it. */
export function checkRestorer(
  editor: Editor,
  claim: ShownClaim,
  earlier: ClaimCheckAttributes,
): () => void {
  const from = Math.min(claim.from, claim.sentence.from);
  const to = Math.max(claim.to, claim.sentence.to);
  const words = editor.state.doc.textBetween(from, to, "\n", INLINE_NODE);
  const start = keptPlace(editor, from);
  const end = keptPlace(editor, to);
  return () => {
    const at = { from: start(), to: end() };
    if (
      at.from !== null &&
      at.to !== null &&
      at.from < at.to &&
      editor.state.doc.textBetween(at.from, at.to, "\n", INLINE_NODE) === words
    )
      restoreCheckAt(editor, { from: at.from, to: at.to }, earlier);
  };
}

/** Puts back `earlier` over the words from `from` to `to`, as Undo has brought them back. */
export function restoreCheckAt(
  editor: Editor,
  range: { from: number; to: number },
  earlier: ClaimCheckAttributes,
): void {
  if (editor.isDestroyed) return;
  const type = editor.state.schema.marks[CLAIM_CHECK_MARK];
  if (!type) return;
  const from = Math.max(0, range.from);
  const to = Math.min(editor.state.doc.content.size, range.to);
  if (from >= to) return;
  const tr = editor.state.tr;
  removeOwnMark(tr, from, to, type);
  addMarkAllowed(tr, from, to, type.create(storedCheck(earlier)));
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

export interface CheckSentencesOptions {
  ranges?: readonly { from: number; to: number }[];
  allDocuments?: boolean;
  part?: { id: string; span: { start: number; end: number } };
  followPlace?: string;
  /** Automatic rechecks after an edit stay quiet when no AI is connected (#4853). */
  quietIfNotReady?: boolean;
}

/** Whether a post-edit recheck should stay quiet: only when no AI is connected (#4853). */
export const isQuietNotReady = (
  result: CheckSentencesResult | { kind: "failed" },
  quietIfNotReady: boolean,
): boolean =>
  quietIfNotReady && result.kind === "not-ready" && result.readiness.reason === "no-provider";
