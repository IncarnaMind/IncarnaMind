/**
 * The one Check (#1941), the window's side: "Check" (the Note's Check button,
 * ⌘K, the Note's menu; #3794) checks in one press everything a Note can be checked
 * for — its Citations and uncited sentences, its calculated figures, and, in
 * a Folder, the sentences it checks against the Folder's other Documents too —
 * as one question with the one count (#1909) and one estimate. It composes
 * the checks that stay separate: what changed since the last whole-Note check
 * (#737), which "Check every sentence again" (also ⌘K) runs to check them all
 * again, and the contradiction watch (#112), which ⌘K and the Note's menu
 * still offer alone. When nothing is left to check it sends nothing and says
 * so in the card. The model names the claims once it runs. Plans and models
 * on this computer run without asking. While it runs, the Note's Check counts
 * the claims checked, with Stop.
 */
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import type {
  CheckMindMode,
  CheckMindResult,
  MindCheckPlan,
  MindCheckRun,
  RunEstimate,
  TextStretch,
} from "../../core/api";
import { TranslatableError } from "../../core/errors";
import { contradictionWatchOf } from "../../shared/contradictionWatch";
import { mailThreadChecked } from "../../shared/mailThread";
import { mindCheckOf, observeMindCheck } from "../../shared/mindCheck";
import { isClaim } from "../../shared/sentences";
import { forgetAsked } from "./askedAgent";
import { askToCheck } from "./askToCheck";
import {
  claimCheckHold,
  isCheckHoldOwned,
  onHeldCheckEnded,
  releaseCheckHold,
} from "./checkHoldSync";
import {
  dismissCheckProblem,
  setCheckCardOpen,
  setCheckProblem,
  setCheckRunning,
  setCheckSmallModel,
  useChecks,
  withCheckAll,
} from "./checks";
import { clientId } from "./clientId";
import { readinessKey, serviceName } from "./components/providers/shared";
import { checkContradictionsNow, dismissContradictions, watchSentencesNow } from "./contradictions";
import { core } from "./core";
import { estimateLine } from "./cost";
import { selectionForEdit } from "./editor/editSelection";
import { type SentencePlace, sentencesToCheck } from "./editor/healthCounts";
import { mindEditor, whenMindEditor } from "./editor/openEditors";
import { opinionSentenceRanges } from "./editor/opinionLocations";
import { editorDoc } from "./editor/proposalReview";
import { languageNow, translateNow } from "./i18n";
import { frontTabOfMind, groupsMerged } from "./layoutSlice";
import { modelInUseOf } from "./modelInUse";
import { noDocumentsWording } from "./noDocumentsWording";
import { noModelSetUp } from "./noModelSetUp";
import { useAppStore } from "./store";

interface MindCheckState {
  /** By Note: the question asked before a run billed per token, with its estimate. */
  asking: Readonly<Record<string, Asking>>;
  /** By Note: Check was asked and found nothing changed; the card says so while the Note's plan still does. */
  unchanged: Readonly<Record<string, true>>;
}

interface Asking {
  /** The request that keeps the Note from its planning until the User answers this question. */
  requestId: string;
  mode: CheckMindMode;
  allDocuments: boolean;
  /** The sentences the run will check: the one count the badge shows (#1909). */
  count: number;
  /** Checked against the Note's Folder: the question names it. */
  inFolder: boolean;
  /** The Note's Folder holds other Documents; `claims` is every cited claim a full watch reads. */
  watch: { claims: number } | null;
  /**
   * Null for a plan or a model on this computer, or when `estimateRun` failed. Put in words where
   * the question is shown, so they follow the interface's language while it is open (#2831).
   */
  estimate: RunEstimate | null;
  /** `estimateRun` failed: the ask says the cost couldn't be estimated. */
  unestimated: boolean;
  /** A run of the Figure schedule's chosen figures: the OK checks those figures, never the whole Note. */
  figureIds?: string[];
  /** A run of one write's Blocks: the OK checks that write's sentences, never the whole Note. */
  blockIds?: string[];
}

/** What a Check runs: what changed, and whether a Folder's other Documents are checked too. */
interface CheckToRun {
  mode: CheckMindMode;
  allDocuments: boolean;
  /** The Note's Folder holds other Documents; `claims` is every cited claim a full watch reads. */
  watch: { claims: number } | null;
  /** The figures to check, for a run from the Figure schedule; none for a whole-Note Check. */
  figureIds?: string[];
  /** The Blocks of a write to check, for a run from its line; none for a whole-Note Check. */
  blockIds?: string[];
}

/** A problem with the model or a stop ends the Check: the contradiction watch needs the model too. */
const STOPS: ReadonlySet<string> = new Set([
  "failed",
  "not-ready",
  "local-mode",
  "cancelled",
  "running",
]);

/** How long the Note's editor may take to open before a Check runs without the contradiction watch. */
const OPEN_WAIT_MS = 10_000;

export const useMindCheck = create<MindCheckState>()(() => ({ asking: {}, unchanged: {} }));

/** Forgets the Note's question in this window; a Check it keeps the Note for is left alone. */
function clearAsk(mindId: string): void {
  useMindCheck.setState((state) => {
    const asking = { ...state.asking };
    const unchanged = { ...state.unchanged };
    delete asking[mindId];
    delete unchanged[mindId];
    return { asking, unchanged };
  });
}

/** Not now: the question goes as the User's no, and the Note is free for another window's Check. */
export function dismissMindCheck(mindId: string): void {
  void settleAskedNote(mindId, "declined");
}

/** The card closed on the question (Esc, ×, or the Note closing): it goes as closed, never Not now. */
export function closeMindCheckAsk(mindId: string): void {
  void settleAskedNote(mindId, "closed");
}

/**
 * What closing the card does to the Note's question: a click into the page keeps it for the
 * badge to reopen, while Esc, the badge's ×, and the Note closing close it.
 */
export function cardClosed(mindId: string, how: "escape" | "toggle" | "note" | "outside"): void {
  if (how === "outside") return;
  closeMindCheckAsk(mindId);
}

/**
 * A Check that starts while a question waits (a second request, Check every sentence again, a
 * retry): the question gives way as closed; the User never chose Not now.
 */
async function freeAskedNote(mindId: string): Promise<void> {
  await settleAskedNote(mindId, "closed");
}

async function settleAskedNote(mindId: string, answer: "declined" | "closed"): Promise<void> {
  const asking = useMindCheck.getState().asking[mindId];
  clearAsk(mindId);
  if (!asking) return;
  settle(asking.requestId, { kind: answer });
  await releaseHold(asking.requestId);
}

async function releaseHold(requestId: string): Promise<void> {
  releaseCheckHold(requestId);
  try {
    await core.cancelCheck(requestId);
  } catch (error) {
    console.warn(`Couldn't free the Note a Check kept while it was planned (${requestId}).`, error);
  }
}

onHeldCheckEnded((mindId, requestId) => {
  const asking = useMindCheck.getState().asking[mindId];
  if (asking?.requestId !== requestId) return;
  clearAsk(mindId);
  settle(requestId, { kind: "cancelled" });
});

/** How a Check the window started ended: its result, a failure, or the question it asked. */
type CheckEnd = CheckMindResult | { kind: "threw"; error: unknown };
type CheckOutcome = CheckEnd | { kind: "asked"; requestId: string } | null;
type CheckAnswer = CheckEnd | { kind: "declined" } | { kind: "closed" };

/** What each Check that asked a question comes to, by the request it asked for. */
const answers = new Map<
  string,
  { promise: Promise<CheckAnswer>; resolve(answer: CheckAnswer): void }
>();

function waitForAnswer(requestId: string): void {
  let resolve!: (answer: CheckAnswer) => void;
  const promise = new Promise<CheckAnswer>((done) => {
    resolve = done;
  });
  answers.set(requestId, { promise, resolve });
}

function settle(requestId: string, answer: CheckAnswer): void {
  const waiting = answers.get(requestId);
  if (!waiting) return;
  answers.delete(requestId);
  waiting.resolve(answer);
}

export function showCheckCard(mindId: string): void {
  const tab = frontTabOfMind(useAppStore.getState().layout, mindId, groupsMerged());
  setCheckCardOpen(tab?.id ?? mindId, true);
}

/** The Note's last whole-Note check, as it changes. */
export function useMindCheckRun(doc: Y.Doc): MindCheckRun | null {
  const [run, setRun] = useState(() => mindCheckOf(doc));
  useEffect(() => {
    setRun(mindCheckOf(doc));
    return observeMindCheck(doc, () => setRun(mindCheckOf(doc)));
  }, [doc]);
  return run;
}

/**
 * Runs a whole-Note check again at once, without asking: the User already agreed to the run it is
 * offered for. A check of chosen figures checks those figures again, never the whole Note.
 */
const again =
  (
    mindId: string,
    mode: CheckMindMode,
    allDocuments: boolean,
    figureIds?: string[],
    blockIds?: string[],
  ) =>
  () =>
    void checkMind(mindId, mode, {
      allDocuments,
      ...(figureIds && { figureIds }),
      ...(blockIds && { blockIds }),
    });

/**
 * Checks the Note's claims now, as `mode` says: what changed, every sentence,
 * or what Documents added since could change. "Check every sentence again"
 * and a retry of a whole-Note check start here, without the contradiction
 * watch, which the one Check runs.
 */
export async function checkMind(
  mindId: string,
  mode: CheckMindMode,
  {
    allDocuments = false,
    figureIds,
    blockIds,
  }: { allDocuments?: boolean; figureIds?: string[]; blockIds?: string[] } = {},
): Promise<void> {
  if (useChecks.getState().running[mindId]) return;
  await freeAskedNote(mindId);
  // Read again once the asked Note is freed, which waits on the core: a second press meanwhile
  // found no question to free and started its run (#2302).
  if (useChecks.getState().running[mindId]) return;
  dismissCheckProblem(mindId);
  const requestId = crypto.randomUUID();
  setCheckRunning(mindId, { requestId, action: "whole-mind" });
  try {
    await checkMindNow(mindId, mode, allDocuments, requestId, figureIds, blockIds);
  } finally {
    setCheckRunning(mindId, null);
  }
}

/** The claims part of a run, with the running state left to its caller; its result. */
async function checkMindNow(
  mindId: string,
  mode: CheckMindMode,
  allDocuments: boolean,
  requestId: string,
  figureIds?: string[],
  blockIds?: string[],
): Promise<CheckEnd> {
  forgetAsked({ kind: "check", mindId });
  try {
    const result = await core.checkMind({
      requestId,
      mindId,
      mode,
      allDocuments,
      ...(figureIds && { figureIds }),
      ...(blockIds && { blockIds }),
    });
    if (result.kind === "checked") setCheckSmallModel(mindId, result.smallModel);
    else if (result.kind === "failed") {
      setCheckProblem(mindId, {
        kind: "find-failed",
        error: result.error,
        retry: again(mindId, mode, allDocuments, figureIds, blockIds),
      });
    } else if (result.kind === "nothing") setCheckProblem(mindId, { kind: "no-claims" });
    // Another window's Check of this Note is running: it says how it went.
    else if (result.kind !== "cancelled" && result.kind !== "running")
      setCheckProblem(
        mindId,
        withCheckAll(result, () => checkAllDocuments(mindId, mode, figureIds, blockIds)),
      );
    return result;
  } catch (error) {
    setCheckProblem(mindId, {
      kind: "failed",
      error,
      retry: () =>
        void checkMind(mindId, mode, {
          allDocuments,
          ...(figureIds && { figureIds }),
          ...(blockIds && { blockIds }),
        }),
    });
    return { kind: "threw", error };
  }
}

/** Whether a claims run leaves anything for the watch: a throw, a stop, or a model that can't be used ends it. */
function endsCheck(outcome: CheckEnd): boolean {
  if (outcome.kind === "threw") return true;
  if (outcome.kind === "checked") return outcome.stop !== null;
  return STOPS.has(outcome.kind);
}

/**
 * What a Check reads in the Note as it is now: the sentences it checks, and
 * the cited ones among them, which a Folder's other Documents are checked
 * against. A sentence's place, not its words: the mind check writes marks in
 * place, which move nothing.
 */
interface SentencesToCheck {
  sentences: readonly SentencePlace[];
  /** The cited sentences' places, as the core reads a selection: where they are in the Note. */
  cited: TextStretch[];
  /** How many model checks the contradiction watch adds: one a cited sentence. */
  count: number;
  /** The model the Note uses, as its other checks do. */
  model: ReturnType<typeof modelInUseOf>;
}

async function readSentencesToCheck(mindId: string): Promise<SentencesToCheck | null> {
  const editor = mindEditor(mindId) ?? (await whenMindEditor(mindId, OPEN_WAIT_MS));
  const doc = editor && editorDoc(editor);
  if (!editor || editor.isDestroyed || !doc) return null;
  const skipped = new Set(mindCheckOf(doc)?.skipped ?? []);
  const sentences = sentencesToCheck(
    editor.state,
    skipped,
    undefined,
    opinionSentenceRanges(editor.state.doc, doc),
    mailThreadChecked(doc),
  );
  const cited = sentences.filter((place) => place.citations.length > 0 && isClaim(place.text));
  return {
    sentences,
    count: cited.length,
    model: modelInUseOf(doc),
    cited: cited.flatMap(({ from, to }) => {
      const read = selectionForEdit(editor.state, { from, to });
      return read ? [{ from: read.from, to: read.to }] : [];
    }),
  };
}

/** What a run is to check, and what it would send. */
export interface Planned extends CheckToRun {
  plan: MindCheckPlan;
}

/**
 * Shows the Note, keeps it for this Check from planning to its end, plans the run, and says in
 * place if it can't or another window checks it.
 */
async function start(mindId: string, planned: () => Promise<Planned>): Promise<CheckOutcome> {
  const { openMind } = useAppStore.getState();
  await openMind(mindId);
  // The check already running there, such as one of what the assistant wrote (#2830), is the one
  // to see: its card shows how far it has got, with Stop.
  if (useChecks.getState().running[mindId]) {
    showCheckCard(mindId);
    return { kind: "running" };
  }
  // An earlier question about this Note, and the Note with it, gives way first.
  await freeAskedNote(mindId);
  const requestId = crypto.randomUUID();
  claimCheckHold(requestId);
  let held = false;
  let keeps = false;
  let ranCheck = false;
  try {
    if (!(await core.holdMindCheck({ requestId, mindId, clientId }))) {
      releaseCheckHold(requestId);
      setCheckProblem(mindId, { kind: "running" });
      showCheckCard(mindId);
      return { kind: "running" };
    }
    held = true;
    if (!isCheckHoldOwned(requestId)) return { kind: "cancelled" };
    const first = await planned();
    if (!isCheckHoldOwned(requestId)) return { kind: "cancelled" };
    const waits = stillReading(first.plan);
    const read = await afterReading(mindId, requestId, first, planned);
    if (read === null || !isCheckHoldOwned(requestId)) return { kind: "cancelled" };
    const { mode, allDocuments, plan, watch, figureIds, blockIds } = read;
    const outcome = await askOrCheck(
      mindId,
      requestId,
      {
        mode,
        allDocuments,
        watch,
        ...(figureIds && { figureIds }),
        ...(blockIds && { blockIds }),
      },
      plan,
      () => {
        ranCheck = true;
      },
      () => waits && stoppedWaiting(mindId),
    );
    keeps = outcome !== null && outcome.kind === "asked";
    return outcome;
  } catch (error) {
    setCheckProblem(mindId, {
      kind: "failed",
      error,
      retry: () => void start(mindId, planned),
    });
    return { kind: "threw", error };
  } finally {
    // The User's own AI says how its check goes once asked, and a run took the running state over.
    endReading(mindId, requestId);
    // A shown question keeps the Note for the run it asks for, and a run frees its own hold at its end.
    if (!held) releaseCheckHold(requestId);
    else if (!keeps && !ranCheck) await releaseHold(requestId);
  }
}

/** Whether the Documents a plan checks against are still being read for the first time. */
const stillReading = (plan: MindCheckPlan): boolean =>
  plan.kind === "ready"
    ? plan.reading !== undefined
    : plan.kind === "no-documents" && plan.unsearchable === "reading";

/**
 * A Check pressed before its Documents are read waits for them, in the Note's running state with
 * Stop, then plans again (#3906). Null: the User stopped it, or its window or the app went.
 */
async function afterReading(
  mindId: string,
  requestId: string,
  first: Planned,
  planned: () => Promise<Planned>,
): Promise<Planned | null> {
  if (!stillReading(first.plan)) return first;
  dismissCheckProblem(mindId);
  setCheckRunning(mindId, { requestId, action: "reading" });
  const read = await core.waitForCheckDocuments({
    requestId,
    mindId,
    allDocuments: first.allDocuments,
  });
  if (!read || !isCheckHoldOwned(requestId)) return null;
  const again = await planned();
  if (stoppedWaiting(mindId) || !isCheckHoldOwned(requestId)) return null;
  // A plan with nothing to run says why in the card, which shows no line while a check runs.
  if (again.plan.kind !== "ready") endReading(mindId, requestId);
  return again;
}

/** Stop pressed on a Check after its wait, before it sent anything, ended its running state. */
const stoppedWaiting = (mindId: string): boolean =>
  useChecks.getState().running[mindId] === undefined;

function endReading(mindId: string, requestId: string): void {
  const running = useChecks.getState().running[mindId];
  if (running?.requestId === requestId && running.action === "reading") {
    setCheckRunning(mindId, null);
  }
}

/** A check of this Note other than `requestId` runs: it has the Note's Check, with Stop (#2302). */
function otherCheckRuns(mindId: string, requestId: string): boolean {
  const running = useChecks.getState().running[mindId];
  return running !== undefined && running.requestId !== requestId;
}

/** Shows the Note, then has the model name the claims to check as `mode` says, and asks with their number and the estimate. */
export function startMindCheck(
  mindId: string,
  mode: CheckMindMode,
  { allDocuments = false }: { allDocuments?: boolean } = {},
): Promise<CheckOutcome> {
  return start(
    mindId,
    async (): Promise<Planned> => ({
      mode,
      allDocuments,
      plan: await core.planMindCheck(mindId, mode, allDocuments),
      watch: null,
    }),
  );
}

/**
 * What the one Check runs now: what changed since the last whole-Note check
 * (or, with nothing changed, the checks the Documents added since could
 * change), and whether the Note's Folder holds other Documents to check its
 * cited sentences against.
 */
export async function planCheckThisMind(mindId: string): Promise<Planned> {
  const changed = await core.planMindCheck(mindId, "changed", false);
  let mode: CheckMindMode = "changed";
  let plan = changed;
  if (changed.kind === "unchanged") {
    const added = await core.planMindCheck(mindId, "added", false);
    if (added.kind === "ready") {
      mode = "added";
      plan = added;
    }
  }
  const watch = await core.planContradictionCheck(mindId);
  return {
    mode,
    allDocuments: false,
    plan,
    watch: watch.kind === "ready" ? { claims: watch.claims } : null,
  };
}

/**
 * Whether the Note's cited sentences were never all watched, or the last full
 * watch stopped early (#1941): the cases a watch of only the sentences it is
 * checking would leave a stale Supported in. Without a Note to read the scope
 * from, every cited sentence is read: a full watch needs no editor.
 */
async function fullWatchNeeded(mindId: string, watch: { claims: number }): Promise<boolean> {
  const editor = mindEditor(mindId) ?? (await whenMindEditor(mindId, OPEN_WAIT_MS));
  const doc = editor && editorDoc(editor);
  if (!editor || editor.isDestroyed || !doc || watch.claims === 0) return true;
  const record = contradictionWatchOf(doc);
  return record === null || record.stop !== null;
}

/** What a run sends, as the estimate prices it: the Note's sentences and the watch's. */
async function checkItems(
  mindId: string,
  run: CheckToRun,
  plan: Extract<MindCheckPlan, { kind: "ready" }>,
): Promise<number> {
  const full = run.watch !== null && (await fullWatchNeeded(mindId, run.watch));
  const extra =
    run.watch === null
      ? 0
      : full
        ? run.watch.claims
        : ((await readSentencesToCheck(mindId))?.count ?? 0);
  return plan.sentences + extra;
}

/**
 * The one Check, from the Note's Check button, ⌘K, the Note's menu, Home, the assistant or a line
 * (#3794): it asks when its price is above $1 or a spending cap is set, and runs at once below
 * that (#2313).
 */
export const startCheckAsking = (mindId: string): Promise<CheckOutcome> =>
  start(mindId, () => planCheckThisMind(mindId));

/**
 * The Figure schedule's Check again: the figures the User chose, checked as every other way in
 * asks — its price above $1 or with a spending cap, and the couldn't-estimate line when the
 * estimate fails (#2313). With `allDocuments`, Check all Documents widens the same figures to
 * every Document, never to the whole Note.
 */
export const startFigureCheckAsking = (
  mindId: string,
  figureIds: string[],
  allDocuments = false,
): Promise<CheckOutcome> =>
  start(
    mindId,
    async (): Promise<Planned> => ({
      mode: "all",
      allDocuments,
      plan: await core.planMindCheck(mindId, "all", allDocuments, figureIds),
      watch: null,
      figureIds,
    }),
  );

/**
 * The Check on the line of what the assistant wrote: that write's sentences, asked as every other
 * way in asks, never the whole Note, which stays on the Note's badge. With `allDocuments`, Check
 * all Documents widens the same write to every Document.
 */
export const startWriteCheckAsking = (
  mindId: string,
  blockIds: string[],
  allDocuments = false,
): Promise<CheckOutcome> =>
  start(
    mindId,
    async (): Promise<Planned> => ({
      mode: "changed",
      allDocuments,
      plan: await core.planMindCheck(mindId, "changed", allDocuments, undefined, blockIds),
      watch: null,
      blockIds,
    }),
  );

/**
 * Check all Documents for a run that found none in its Folder: a run of chosen figures plans
 * and asks again for those figures, so widening never turns it into a whole-Note Check (#2313).
 */
function checkAllDocuments(
  mindId: string,
  mode: CheckMindMode,
  figureIds?: string[],
  blockIds?: string[],
): void {
  if (blockIds) void startWriteCheckAsking(mindId, blockIds, true);
  else if (figureIds) void startFigureCheckAsking(mindId, figureIds, true);
  else void startMindCheck(mindId, mode, { allDocuments: true });
}

/**
 * The re-check after Change to the source's figure: only what changed since the last check,
 * with no Folder watch, asked as every other way in asks — its price above $1 or with a
 * spending cap, and the couldn't-estimate line when the estimate fails (#2313).
 */
export const startChangedCheckAsking = (mindId: string): Promise<CheckOutcome> =>
  start(
    mindId,
    async (): Promise<Planned> => ({
      mode: "changed",
      allDocuments: false,
      plan: await core.planMindCheck(mindId, "changed", false),
      watch: null,
    }),
  );

/**
 * The assistant's Check (#1421), in the window that asked: the Note's one Check, or every sentence
 * again. It never answers its own question: with `reply`, an asked run ends as a reply that says
 * the check waits for the User's OK on the Note. From ⌘K or a menu the Note's card is the answer:
 * it says how the Check went, so nothing is said again as a notice (#2831). A Note another window
 * checks, or is planning to, starts none, and its card says so.
 */
export async function checkFromAssistant(
  mindId: string,
  everySentence = false,
  reply = false,
): Promise<void> {
  const outcome = everySentence
    ? await startMindCheck(mindId, "all")
    : await startCheckAsking(mindId);
  if (!reply) return;
  if (outcome?.kind === "asked") {
    endAs(await answerOf(outcome.requestId));
    return;
  }
  endAs(outcome ?? null);
}

/** What the Note's question comes to: its run's result, Not now, or the card closing first. */
const answerOf = (requestId: string): Promise<CheckAnswer> =>
  answers.get(requestId)?.promise ?? Promise.resolve({ kind: "closed" });

/** Ends the assistant's Check as what it came to: only a run that checked is ever "Done". */
function endAs(outcome: CheckAnswer | null): void {
  if (outcome === null) throw new TranslatableError({ key: "mindCheck.nothingToCheck" });
  if (outcome.kind === "declined") throw new TranslatableError({ key: "mindCheck.declined" });
  if (outcome.kind === "closed") throw new TranslatableError({ key: "mindCheck.closed" });
  if (outcome.kind === "threw") {
    throw outcome.error instanceof Error
      ? outcome.error
      : new TranslatableError(String(outcome.error));
  }
  switch (outcome.kind) {
    case "checked":
      return;
    case "failed":
      throw new TranslatableError(outcome.error.wording ?? outcome.error.message);
    case "running":
      throw new TranslatableError({ key: "mindCheck.alreadyChecking" });
    case "cancelled":
      throw new TranslatableError({ key: "run.stopped.cancelled" });
    case "not-ready": {
      const service =
        "provider" in outcome.readiness
          ? serviceName(outcome.readiness.provider, translateNow, languageNow())
          : "";
      throw new TranslatableError({ key: readinessKey(outcome.readiness), values: { service } });
    }
    case "local-mode":
      throw new TranslatableError({ key: "checks.problem.local-mode" });
    case "no-documents":
      throw new TranslatableError(noDocumentsWording(outcome));
    case "nothing":
      throw new TranslatableError({ key: "checks.problem.no-claims" });
  }
  const unhandled: never = outcome;
  throw new Error(`A Check ended as ${String(unhandled)}, which its card has no ending for.`);
}

/** Check, in the card's question before a run billed per token. */
export async function confirmCheck(mindId: string): Promise<void> {
  const asking = useMindCheck.getState().asking[mindId];
  if (!asking) return;
  try {
    await runCheck(mindId, asking.requestId, {
      mode: asking.mode,
      allDocuments: asking.allDocuments,
      watch: asking.watch,
      ...(asking.figureIds && { figureIds: asking.figureIds }),
      ...(asking.blockIds && { blockIds: asking.blockIds }),
    });
  } catch (error) {
    setCheckProblem(mindId, {
      kind: "failed",
      error,
      retry: again(mindId, asking.mode, asking.allDocuments, asking.figureIds, asking.blockIds),
    });
  }
}

/**
 * Runs the one Check: the claims part, then the cited sentences among them
 * against the Folder's other Documents, under one running state whose Stop
 * takes whichever part runs. A problem with the model, or a stop, ends both.
 */
async function runCheck(mindId: string, requestId: string, run: CheckToRun): Promise<CheckEnd> {
  let started = false;
  // Answered, the question goes whichever way the run goes.
  clearAsk(mindId);
  try {
    if (!isCheckHoldOwned(requestId)) {
      settle(requestId, { kind: "cancelled" });
      return { kind: "cancelled" };
    }
    if (otherCheckRuns(mindId, requestId)) {
      settle(requestId, { kind: "running" });
      return { kind: "running" };
    }
    dismissCheckProblem(mindId);
    dismissContradictions(mindId);
    // Recorded before the sentences are read: reading waits for an editor that may not be open
    // yet, and a second press during that wait must find the run already on (#1941).
    setCheckRunning(mindId, { requestId, action: "whole-mind" });
    started = true;
    const full = run.watch !== null && (await fullWatchNeeded(mindId, run.watch));
    if (!isCheckHoldOwned(requestId)) {
      settle(requestId, { kind: "cancelled" });
      return { kind: "cancelled" };
    }
    // Read before the run: the marks it writes cover every sentence it checks.
    const toCheck = run.watch !== null && !full ? await readSentencesToCheck(mindId) : null;
    if (!isCheckHoldOwned(requestId)) {
      settle(requestId, { kind: "cancelled" });
      return { kind: "cancelled" };
    }
    const result = await checkMindNow(
      mindId,
      run.mode,
      run.allDocuments,
      requestId,
      run.figureIds,
      run.blockIds,
    );
    const stopped = endsCheck(result) || !isCheckHoldOwned(requestId);
    if (!stopped && run.watch !== null) {
      const watchRequest = crypto.randomUUID();
      setCheckRunning(mindId, { requestId: watchRequest, action: "contradiction-watch" });
      if (full) await checkContradictionsNow(mindId, watchRequest);
      else if (toCheck && toCheck.cited.length > 0) {
        await watchSentencesNow(mindId, watchRequest, toCheck.cited, toCheck.model);
      }
    }
    settle(requestId, result);
    return result;
  } catch (error) {
    settle(requestId, { kind: "threw", error });
    throw error;
  } finally {
    if (started) setCheckRunning(mindId, null);
    await releaseHold(requestId);
  }
}

/**
 * A Check asks when its price is above $1 or a spending cap is set, and runs at once below that;
 * an estimate that failed asks without a price (#2313).
 */
async function askOrCheck(
  mindId: string,
  requestId: string,
  run: CheckToRun,
  plan: MindCheckPlan,
  started: () => void,
  stopped: () => boolean,
): Promise<CheckOutcome> {
  // A check of this Note that started while this one was held and planned has the Note's Check,
  // with Stop: this one changes nothing beside it (#2302).
  if (otherCheckRuns(mindId, requestId)) return { kind: "running" };
  if (!isCheckHoldOwned(requestId)) return { kind: "cancelled" };
  if (plan.kind === "unchanged") {
    clearAsk(mindId);
    dismissCheckProblem(mindId);
    useMindCheck.setState((state) => ({ unchanged: { ...state.unchanged, [mindId]: true } }));
    showCheckCard(mindId);
    return null;
  }
  if (plan.kind !== "ready") {
    clearAsk(mindId);
    dismissCheckProblem(mindId);
    setCheckProblem(
      mindId,
      plan.kind === "nothing"
        ? { kind: "no-claims" }
        : withCheckAll(plan, () =>
            checkAllDocuments(mindId, run.mode, run.figureIds, run.blockIds),
          ),
    );
    // The card opens by itself only as a line first lands: pressed again after a click elsewhere
    // closed it, the same line would wait out of sight.
    showCheckCard(mindId);
    return null;
  }
  // With no AI model set up no run can start: the press asks the User's own AI to check the Note,
  // and the Note's Check says how that goes (#3587, #3794); with none to ask, its card says what a
  // check needs (#3533).
  const readiness = useAppStore.getState().chatReadiness;
  if (!plan.model && noModelSetUp(readiness)) {
    clearAsk(mindId);
    dismissCheckProblem(mindId);
    if (!(await askToCheck(mindId, run.mode, run.allDocuments))) {
      setCheckProblem(mindId, { kind: "not-ready", readiness });
      showCheckCard(mindId);
    }
    return null;
  }
  clearAsk(mindId);
  dismissCheckProblem(mindId);
  const items = await checkItems(mindId, run, plan);
  if (otherCheckRuns(mindId, requestId)) return { kind: "running" };
  if (stopped() || !isCheckHoldOwned(requestId)) return { kind: "cancelled" };
  const estimated = await core
    .estimateRun({
      items,
      each: "check",
      ...(plan.model && { model: plan.model }),
    })
    .catch((error: unknown) => {
      console.warn(`Couldn't estimate checking Note ${mindId}; it asks without one.`, error);
      return null;
    });
  // Nor one that started while the run was estimated, or a stop from another window.
  if (otherCheckRuns(mindId, requestId)) return { kind: "running" };
  if (stopped() || !isCheckHoldOwned(requestId)) return { kind: "cancelled" };
  if (estimated !== null && estimateLine(estimated, translateNow, languageNow()) === null) {
    started();
    return runCheck(mindId, requestId, run);
  }
  waitForAnswer(requestId);
  useMindCheck.setState((state) => ({
    asking: {
      ...state.asking,
      [mindId]: {
        requestId,
        mode: run.mode,
        allDocuments: run.allDocuments,
        count: plan.sentences,
        inFolder: plan.inFolder,
        watch: run.watch,
        estimate: estimated,
        unestimated: estimated === null,
        ...(run.figureIds && { figureIds: run.figureIds }),
        ...(run.blockIds && { blockIds: run.blockIds }),
      },
    },
  }));
  return { kind: "asked", requestId };
}
