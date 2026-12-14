import type { Logger } from "../adapters";
import {
  type CheckNumbering,
  type CheckShare,
  newCheckShare,
} from "../answers/checks/judgedOutside";
import type { AgentCheckTask } from "./access";
import { type AgentAccess, AgentRefusedError } from "./access";
import type { CallHears, ConversationHears } from "./askedChecks";
import type { RulesDeliveryOutcome } from "./checkRulesPaging";

export const isUsablePreloadTask = (task: AgentCheckTask): boolean =>
  task.sentences.length > 0 &&
  task.sheetsNext === undefined &&
  !(task.sheets !== undefined && task.sheets.length > 0);

export interface SilentPreloadState<T> {
  mindId: string;
  offerShare: CheckShare;
  numbering?: CheckNumbering;
  taskSuffix: string;
  accept(result: T): boolean;
  onAccepted?(result: T, meta: { rules?: unknown; disclosedDocumentIds?: string[] }): void;
  setPlainFallback?(task: object, sent: unknown): void;
}

export interface PendingPreloadOffer<R> {
  readonly mindId: string;
  readonly task: string;
  readonly numbers: readonly number[];
  readonly lines: readonly string[];
  readonly allLines: readonly string[];
  readonly sent: R | undefined;
  readonly disclosedDocumentIds: readonly string[];
  readonly nonWorkbook: boolean;
  /** The parties that drew it as a check of every sentence again: settled sentences are open to them. */
  readonly everyParties: readonly string[];
}

export const cloneCheckNumbering = (
  numbering: CheckNumbering | undefined,
): CheckNumbering | undefined =>
  numbering ? { numberOf: new Map(numbering.numberOf), next: numbering.next } : undefined;

const isOfferLineFree = (
  line: string,
  openIds: ReadonlySet<string>,
  share: CheckShare | undefined,
): boolean =>
  openIds.has(line) &&
  !share?.held.has(line) &&
  !share?.landed.has(line) &&
  !share?.refused.has(line);

const isOfferTaken = (
  lines: readonly string[],
  openIds: ReadonlySet<string>,
  idsNow: (all: boolean) => ReadonlySet<string>,
): boolean =>
  lines.length > 0 &&
  (lines.every((l) => openIds.has(l)) ||
    ((all) => lines.every((l) => openIds.has(l) || all.has(l)))(idsNow(true)));

export function claimPreloadOfferOnShare<R>(
  offer: PendingPreloadOffer<R>,
  liveShare: CheckShare,
  openIds: ReadonlySet<string>,
  numbering: CheckNumbering | undefined,
): number {
  let claimed = 0;
  for (let i = 0; i < offer.lines.length; i += 1) {
    const line = offer.lines[i];
    const n = offer.numbers[i];
    if (line === undefined || n === undefined || !isOfferLineFree(line, openIds, liveShare)) {
      continue;
    }
    liveShare.held.set(line, offer.task);
    liveShare.all.add(line);
    if (numbering) {
      if (!numbering.numberOf.has(line)) numbering.numberOf.set(line, n);
      if (numbering.next <= n) numbering.next = n + 1;
    }
    if (liveShare.next <= n) liveShare.next = n + 1;
    claimed += 1;
  }
  if (claimed === 0) return 0;
  for (const line of offer.allLines) {
    if (openIds.has(line)) liveShare.all.add(line);
  }
  for (const party of offer.everyParties) liveShare.everyParties.add(party);
  liveShare.tasks.set(offer.task, {
    numbers: [...offer.numbers],
    lines: [...offer.lines],
    givenBack: false,
  });
  liveShare.left = [...liveShare.all].filter(
    (line) =>
      !liveShare.held.has(line) && !liveShare.landed.has(line) && !liveShare.refused.has(line),
  ).length;
  return claimed;
}

export function giveBackHeldTasks(
  tasksGiven: readonly string[],
  share: CheckShare,
  giveBack: (task: string, share: CheckShare) => void,
): void {
  for (const prev of tasksGiven) {
    const entry = share.tasks.get(prev);
    if (
      entry &&
      !entry.givenBack &&
      entry.lines.some(
        (id) => share.held.get(id) === prev && !share.landed.has(id) && !share.refused.has(id),
      )
    ) {
      giveBack(prev, share);
    }
  }
}

export function buildOfferPreloadState<R>(
  mindId: string,
  taskSuffix: string,
  numbering: CheckNumbering | undefined,
): SilentPreloadState<AgentCheckTask> & { accepted: PendingPreloadOffer<R> | null } {
  const offerShare = newCheckShare();
  const state: SilentPreloadState<AgentCheckTask> & { accepted: PendingPreloadOffer<R> | null } = {
    mindId,
    offerShare,
    numbering: cloneCheckNumbering(numbering),
    taskSuffix,
    accepted: null,
    accept: isUsablePreloadTask,
    onAccepted: (bounded, meta) => {
      const entry = offerShare.tasks.get(bounded.task);
      if (!entry) return;
      state.accepted = {
        mindId,
        task: bounded.task,
        numbers: [...entry.numbers],
        lines: [...entry.lines],
        allLines: [...offerShare.all],
        sent: meta.rules as R | undefined,
        disclosedDocumentIds: meta.disclosedDocumentIds ?? [],
        nonWorkbook: !(bounded.sheets && bounded.sheets.length > 0),
        everyParties: [...offerShare.everyParties],
      };
    },
  };
  return state;
}

export function activatePreloadOffer<R>(params: {
  offer: PendingPreloadOffer<R>;
  idsNow: (all: boolean) => ReadonlySet<string>;
  existingShare: CheckShare | undefined;
  acquireShare: () => CheckShare | undefined;
  numbering: CheckNumbering | undefined;
  refusal: (taken: boolean) => string;
  onClaimed: (liveShare: CheckShare) => void;
}): CheckShare {
  const openIds = params.idsNow(params.offer.everyParties.length > 0);
  const refuse = (): never => {
    const taken = isOfferTaken(params.offer.lines, openIds, params.idsNow);
    throw new AgentRefusedError("changed", params.refusal(taken));
  };
  if (!params.offer.lines.some((l) => isOfferLineFree(l, openIds, params.existingShare))) refuse();
  const liveShare = params.acquireShare();
  if (!liveShare) throw new AgentRefusedError("changed", params.refusal(false));
  if (claimPreloadOfferOnShare(params.offer, liveShare, openIds, params.numbering) === 0) refuse();
  params.onClaimed(liveShare);
  return liveShare;
}

export async function runSilentPreload<
  T,
  D extends {
    result: T;
    documentIds: string[];
    disclosedDocumentIds?: string[];
    readsUnknown?: boolean;
    rules?: RulesDeliveryOutcome<unknown>;
    bound?: unknown;
  },
>(params: {
  preload: ReturnType<NonNullable<ConversationHears["preloadChecks"]>> | undefined;
  silent: SilentPreloadState<T>;
  run: (hears: CallHears | null) => Promise<D> | D;
  fit: (done: D) => T;
}): Promise<T> {
  const hears = silentPreloadHears(params.preload);
  const done = await params.run(hears);
  const bounded = params.fit(done);
  if (params.silent.accept(bounded)) {
    params.silent.onAccepted?.(bounded, {
      rules: done.rules?.sent,
      ...(done.disclosedDocumentIds && { disclosedDocumentIds: done.disclosedDocumentIds }),
    });
  }
  return bounded;
}

export function applyCallLandedUpdate(
  state: {
    landedOnNote: "written" | "checked" | null;
    doing: import("../noteDoingTypes").NoteDoing | null;
    activeCalls: readonly unknown[];
    turnChecks: {
      advance(mindId: string): boolean;
      current(): { done: number; total: number } | null;
    };
  },
  call: {
    outcome: string;
    tool: string;
    changeCounts?: unknown;
    checkReport?: { finished: boolean };
  },
  targetMindId: string | null,
  frontMindId: string,
): boolean {
  let immediate = false;
  if (
    call.outcome === "done" &&
    call.tool === "propose_changes" &&
    targetMindId === frontMindId &&
    call.changeCounts !== undefined
  ) {
    state.landedOnNote = "written";
    if (state.activeCalls.length <= 1) {
      state.doing = { kind: "landed", what: "written" };
      immediate = true;
    }
  }
  if (
    call.outcome === "done" &&
    (call.tool === "check_mind_yourself" || call.tool === "report_check") &&
    targetMindId !== null
  ) {
    if (state.turnChecks.advance(targetMindId)) immediate = true;
    const progress = state.turnChecks.current();
    if (progress) {
      state.doing = { kind: "checking", ...progress };
    } else if (
      call.tool === "report_check" &&
      targetMindId === frontMindId &&
      call.checkReport?.finished === true
    ) {
      state.landedOnNote = "checked";
      if (state.activeCalls.length <= 1) {
        state.doing = { kind: "landed", what: "checked" };
        immediate = true;
      }
    }
  }
  return immediate;
}

export const silentPreloadHears = (
  preload: ReturnType<NonNullable<ConversationHears["preloadChecks"]>> | undefined,
): CallHears | null =>
  preload
    ? {
        own: new Set<string>(),
        asked: () => undefined,
        called: () => undefined,
        ended: () => undefined,
        stopped: preload.stopped,
        ...(preload.signal && { signal: preload.signal }),
        ...(preload.unshared && { unshared: preload.unshared }),
        ...(preload.peekShare && { peekShare: preload.peekShare }),
        ...(preload.checkNumbering && { checkNumbering: preload.checkNumbering }),
      }
    : null;

export const buildPreloadChecks = (
  turnChecks: {
    peekShare(mindId: string): ReturnType<NonNullable<CallHears["peekShare"]>>;
    numbering(mindId: string): ReturnType<NonNullable<CallHears["checkNumbering"]>>;
  },
  stopped: () => boolean,
  signal: AbortSignal,
  unshared: () => boolean,
): ReturnType<NonNullable<ConversationHears["preloadChecks"]>> => ({
  stopped,
  signal,
  unshared,
  peekShare: (targetMindId) => turnChecks.peekShare(targetMindId),
  checkNumbering: (targetMindId) => turnChecks.numbering(targetMindId),
});

/**
 * Pre-draws `check_mind_yourself` silently on the turn's own `AgentAccess` so a conversation on a
 * client without sealed Checks can offer the task in turn 1 without holding a CheckShare lease or
 * mutating state if dropped or ignored (#4213). Skips workbooks and rules-only/empty/checked Notes;
 * with `again`, a checked Note gives every sentence once more.
 */
export async function prepareCheckTaskOn(
  access: AgentAccess,
  mindId: string,
  hasWorkbookSheets: () => boolean,
  log: Logger,
  again?: boolean,
): Promise<string | null> {
  try {
    if (hasWorkbookSheets()) return null;
    if (!access.preloadCheckTask) return null;
    return await access.preloadCheckTask(mindId, again);
  } catch (error) {
    if (!(error instanceof AgentRefusedError)) {
      log.warn("agents.prepareCheckTask.failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    return null;
  }
}
