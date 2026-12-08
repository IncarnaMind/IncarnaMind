import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { Logger } from "../adapters";
import type { AgentClientId } from "../api";
import type { AgentCheckTask } from "./access";
import { type AgentAccess, AgentRefusedError } from "./access";
import type { CallHears, ConversationHears } from "./askedChecks";
import type { RequestTraceStore } from "./requestTrace";

export const formatProposeWrote = (
  wroteText: string | undefined,
  applied: boolean,
  t: (key: MessageKey, params?: MessageParams) => string,
): string | undefined =>
  wroteText
    ? applied
      ? wroteText
      : t("agents.propose.wroteWaiting", { names: wroteText })
    : undefined;

export const formatProposeWhy = (
  held: boolean,
  holds: "most" | "window" | null | undefined,
  earlier: number,
  hasFront: boolean,
  askedHere: boolean,
  t: (key: MessageKey, params?: MessageParams) => string,
): { why?: string } => {
  if (!held && hasFront && !askedHere) return { why: t("agents.propose.outsideSelection") };
  if (holds === "window") {
    return {
      why: t(earlier > 0 ? "agents.propose.windowGoneWithEarlier" : "agents.propose.windowGone"),
    };
  }
  if (held || holds === "most") {
    return {
      why: t(
        earlier > 0 ? "agents.propose.heldMostTextWithEarlier" : "agents.propose.heldMostText",
      ),
    };
  }
  return {};
};

export const formatProposeUncited = (
  mindId: string,
  uncitedRows: readonly { blockId: string; sentence: string }[],
  paragraphByBlock: ReadonlyMap<string, string>,
  maxUncited: number,
  clipFn: (value: string, max: number) => string,
  t: (key: MessageKey, params?: MessageParams) => string,
): { uncited: string[]; uncitedLeft: string | undefined } => {
  const uncited = uncitedRows.slice(0, maxUncited).map(({ blockId, sentence }) => {
    const at = paragraphByBlock.get(blockId);
    const clipped = clipFn(sentence, 200);
    return at ? `${at}: ${clipped}` : clipped;
  });
  const more = Math.max(0, uncitedRows.length - maxUncited);
  const uncitedLeft =
    more > 0
      ? t(more === 1 ? "agents.write.uncitedLeft.one" : "agents.write.uncitedLeft.other", {
          count: more,
          mindId,
        })
      : undefined;
  return { uncited, uncitedLeft };
};

export const formatProposePlaced = (
  written: {
    placedAtEndFromRead: boolean;
    beforeLastParagraph: string | null;
    placedAfterAccepted: string | null;
  },
  applied: boolean,
  t: (key: MessageKey, params?: MessageParams) => string,
): string | undefined => {
  if (written.placedAtEndFromRead) {
    if (applied) {
      return written.beforeLastParagraph !== null
        ? t("agents.propose.placedAtEnd", { last: written.beforeLastParagraph })
        : t("agents.propose.placedAtEnd.empty");
    }
    return written.beforeLastParagraph !== null
      ? t("agents.propose.placedAtEndWaiting", { last: written.beforeLastParagraph })
      : t("agents.propose.placedAtEndWaiting.empty");
  }
  if (written.placedAfterAccepted !== null) {
    if (applied) {
      return written.placedAfterAccepted === "top"
        ? t("agents.propose.placedAfterAccepted.top")
        : t("agents.propose.placedAfterAccepted", { after: written.placedAfterAccepted });
    }
    return written.placedAfterAccepted === "top"
      ? t("agents.propose.placedAfterAcceptedWaiting.top")
      : t("agents.propose.placedAfterAcceptedWaiting", { after: written.placedAfterAccepted });
  }
  return undefined;
};

export const isUsablePreloadTask = (task: AgentCheckTask): boolean =>
  task.sentences.length > 0 &&
  task.sheetsNext === undefined &&
  !(task.sheets !== undefined && task.sheets.length > 0);

export interface SilentPreloadState<T> {
  mindId: string;
  accept(result: T): boolean;
}

export async function runSilentPreload<
  T,
  D extends {
    result: T;
    documentIds: string[];
    disclosedDocumentIds?: string[];
    readsUnknown?: boolean;
    rules?: { mindId: string; sent?: unknown; alone?: boolean };
    bound?: unknown;
  },
>(params: {
  preload: ReturnType<NonNullable<ConversationHears["preloadChecks"]>> | undefined;
  silent: SilentPreloadState<T>;
  run: (hears: CallHears | null) => Promise<D> | D;
  fit: (done: D) => T;
  commit: (done: D) => void;
}): Promise<T> {
  const hears = silentPreloadHears(params.preload);
  try {
    const done = await params.run(hears);
    const bounded = params.fit(done);
    if (!params.silent.accept(bounded)) {
      params.preload?.discardPreload(params.silent.mindId);
      return bounded;
    }
    params.commit(done);
    params.preload?.markPreloaded(params.silent.mindId);
    return bounded;
  } catch (error) {
    params.preload?.discardPreload(params.silent.mindId);
    throw error;
  }
}

export const commitRulesState = <R>(
  rules: { mindId: string; sent?: R; alone?: boolean } | undefined,
  rulesGiven: Map<string, R>,
  rulesAlone: Set<string>,
): void => {
  if (rules?.sent) rulesGiven.set(rules.mindId, rules.sent);
  if (rules?.alone) rulesAlone.add(rules.mindId);
};

export const proposeDoneField = (
  isConversation: boolean,
  nextToCheck: string | null,
  refusedCount: number,
  uncitedCount: number,
  hasNeedsLookCitation: boolean,
  unreadDocuments: string | undefined,
  doneText: string,
): { done?: string } =>
  isConversation &&
  nextToCheck === null &&
  refusedCount === 0 &&
  uncitedCount === 0 &&
  !hasNeedsLookCitation &&
  unreadDocuments === undefined
    ? { done: doneText }
    : {};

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
        ...(preload.checkShare && { checkShare: preload.checkShare }),
        ...(preload.checkNumbering && { checkNumbering: preload.checkNumbering }),
        ...(preload.onShareTask && { onShareTask: preload.onShareTask }),
        ...(preload.onCheckRepeated && { onCheckRepeated: preload.onCheckRepeated }),
      }
    : null;

export const selectConversationTraceStore = (
  client: AgentClientId,
  store: RequestTraceStore | undefined,
  traceAllPrograms?: boolean,
): RequestTraceStore | undefined =>
  traceAllPrograms || client === "claude-code" || client === "codex" || client === "opencode"
    ? store
    : undefined;

export const buildPreloadChecks = (
  turnChecks: {
    share(mindId: string, create: boolean): ReturnType<NonNullable<CallHears["checkShare"]>>;
    numbering(mindId: string): ReturnType<NonNullable<CallHears["checkNumbering"]>>;
    claim(mindId: string, task: string): void;
    repeated(
      mindId: string,
      detail?: Parameters<NonNullable<CallHears["onCheckRepeated"]>>[1],
    ): void;
    markPreloaded(mindId: string): void;
    discardPreload(mindId: string): void;
  },
  stopped: () => boolean,
  signal: AbortSignal,
  unshared: () => boolean,
): ReturnType<NonNullable<ConversationHears["preloadChecks"]>> => ({
  stopped,
  signal,
  unshared,
  checkShare: (targetMindId, create) => turnChecks.share(targetMindId, create),
  checkNumbering: (targetMindId) => turnChecks.numbering(targetMindId),
  onShareTask: (targetMindId, task) => turnChecks.claim(targetMindId, task),
  onCheckRepeated: (targetMindId, detail) => turnChecks.repeated(targetMindId, detail),
  markPreloaded: (targetMindId) => turnChecks.markPreloaded(targetMindId),
  discardPreload: (targetMindId) => turnChecks.discardPreload(targetMindId),
});

/**
 * Pre-draws `check_mind_yourself` silently on the turn's own `AgentAccess` so a conversation on a
 * client without sealed Checks can offer the task in turn 1 without UI side effects or mutated
 * rule state if dropped or ignored (#4213). Skips workbooks and rules-only/empty/checked Notes.
 */
export async function prepareCheckTaskOn(
  access: AgentAccess,
  mindId: string,
  hasWorkbookSheets: () => boolean,
  log: Logger,
): Promise<string | null> {
  try {
    if (hasWorkbookSheets()) return null;
    if (!access.preloadCheckTask) return null;
    return await access.preloadCheckTask(mindId);
  } catch (error) {
    if (!(error instanceof AgentRefusedError)) {
      log.warn("agents.prepareCheckTask.failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    return null;
  }
}
