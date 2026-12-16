/**
 * The input at a Note's foot, for a User whose own AI is a command-line one IncarnaMind runs in
 * the background (ADR-0034, #3627, #3731): what is asked, how each request goes as the core tells
 * it ("agents.noteTurn"), and the changes it makes in the Note it was asked from, drawn as written
 * as they come in every window (#3885, #3901) and applied in the window that asked once it ends,
 * with the applied-edit line and its Undo, as the assistant's are (`applyTurn`). Active-
 * conversation, History and persistence state live in `./noteConversations`.
 */
import type { EditorState } from "@tiptap/pm/state";
import type * as Y from "yjs";
import { create } from "zustand";
import type {
  AgentPairing,
  NoteAnswer,
  NoteChangeApplied,
  NoteCitation,
  NoteComposedRequest,
  NoteFixRequest,
  NoteHeldEdit,
  NoteMode,
  NoteQuestion,
  NoteRequestPurpose,
  NoteReviseProposal,
  NoteSelectionBlock,
  NoteStep,
  NoteTurn,
  NoteTurnChange,
  NoteTurnEvent,
  NoteTurnLimit,
  NoteTurnProblem,
  NoteTurnReading,
  NoteUnseenTurn,
} from "../../core/api";
import { proposalRequestOf } from "../../shared/proposals";
import {
  askFirstAgent,
  noteAgentsNow,
  preloadAgentsToAsk,
  useAgentsByMind,
  useNoteAgents,
  useOwnAiRunsHere,
} from "./askYourAi";
import { clientId } from "./clientId";
import { pairingRunnerName as nameIn, turnAgentName } from "./components/noteAsk/turnAgent";
import { core } from "./core";
import { mindIdOf, onMindEditorOpen, openMindEditors } from "./editor/openEditors";
import { drawApplying } from "./editor/proposalReview";
import * as missingProgram from "./noteAskMissing";
import { caretOf, refuseLongSelection, selectedForRequest } from "./noteAskSelection";
import {
  connectNoteAskState,
  consumeNoteHistoryRequest,
  deleteNoteConversation,
  moveConversation,
  noteConversationTitle,
  openColumnAt,
  openNoteHistory,
  refreshNoteConversations,
  renameNoteConversation,
  seedConversationFor,
  selectConversation,
  setColumnOpen,
  setNoteDraft,
  setSelectedPairingForMind,
  startNewConversation,
  useColumnOpen,
  useNoteColumns,
  useNoteConversations,
} from "./noteConversations";
import { useNotices } from "./notices";
import { hiddenForOwnAiNow, runsInBackground, useHiddenForOwnAi } from "./ownAiPanel";
import { markStoppingAsks, shouldKeepStopping } from "./ownAiStopState";
import {
  applyDiscardedTurn,
  applyTurnChanges,
  finishTurnApplyTracking,
  isRequestAppliedEarly,
  patchDiscardedTurn,
  patchEndedTurn,
  patchHeldTurn,
  restoreRefusalOf,
  turnApplied,
  unappliedWritingChanges,
} from "./ownAiTurnApply";
import { useAppStore } from "./store";
import { UndoRefused, useUndo } from "./undo";

export {
  consumeNoteHistoryRequest,
  deleteNoteConversation,
  moveConversation,
  noteConversationTitle,
  openColumnAt,
  openNoteHistory,
  refreshNoteConversations,
  renameNoteConversation,
  seedConversationFor,
  selectConversation,
  setColumnOpen,
  setNoteDraft,
  startNewConversation,
  useColumnOpen,
  useNoteColumns,
  useNoteConversations,
};

/** What the User asked, and what it was about: the words selected, if any. */
export interface NoteAsked {
  words: string;
  quote: string;
  selection: NoteSelectionBlock[] | null;
  /** With nothing selected, the opening words of the paragraph the cursor is in; "" for none. */
  caret?: string;
  /** True when the request came from "Ask your AI to fix" on a check result (#4048). */
  fixAsk?: true;
  /** Structured fix request gated in the core against the actual pairing's reach and walls (#4059). */
  fix?: NoteFixRequest;
  /** Structured app-composed request built whole in the core (#822). */
  composed?: NoteComposedRequest;
  /** Waiting proposal being revised from its Change Card (#3655). */
  reviseProposal?: NoteReviseProposal;
  /** Explicit purpose carried from the control that sent the request (#4267). */
  purpose?: NoteRequestPurpose;
}

/** A conversation's latest request, as the input line and conversation body show it. */
export interface NoteAsk {
  conversationId: string | null;
  /** The Note this turn was asked from. */
  mindId: string;
  turnId: string | null;
  pairingId: string;
  agent: string;
  state: NoteTurnEvent["state"];
  doing: NoteTurnEvent["doing"];
  /** When it was sent, ISO 8601 UTC: the line counts the seconds from it while it runs. */
  startedAt: string | null;
  problem: NoteTurnProblem | null;
  limit?: NoteTurnLimit;
  versions: { found: string; lowest: string } | null;
  reply: string;
  /** Of a reply that joins the words of several results, the last's, which the line shows (#3947). */
  newest?: string;
  /** The Citations verified on this reply (#3889). */
  citations: NoteCitation[];
  /** The reply's Yjs check document once checked, or null (#3889). */
  checkDoc: Uint8Array | null;
  /** Paragraphs changed at once in the Note asked from (`mindId`). */
  changed: number;
  waiting: NoteTurnEvent["waiting"];
  made: NoteTurnEvent["made"];
  fresh: boolean;
  /** While it works, the AI has sent nothing for a while. */
  quiet: boolean;
  documentsFound: number;
  /** What its AI asks now and waits on, oldest first (#3653). */
  questions: NoteQuestion[];
  /** While it works, the AI's own mode when no earlier request of the conversation ran in it. */
  mode: string | null;
  /** The requests sent into its run meanwhile that the AI hasn't taken yet (#3765). */
  queued: string[];
  /** Its AI ended it at a question it was told no to: what it asked didn't run (#3653). */
  endedAtAsk?: true;
  /** The messages sent meanwhile that IncarnaMind holds until the reply ends, oldest first (#3765). */
  held: string[];
  /** True Document reading coverage of this turn once settled (#3977). */
  reading?: NoteTurnReading | null;
  /** Sent again once the User lets the agent propose changes. */
  asked: NoteAsked;
  /** Program id when known from the pairing or stored turn. */
  client?: string;
  /** Stop was pressed and the run or editor hand-over is settling (#4392). */
  stopping?: true;
}

/** Terminal outcome of a turn, kept by turnId even when a follow-up takes the visible slot. */
export interface EndedNoteTurn {
  state: Exclude<NoteTurnEvent["state"], "working">;
  changed: number;
  waiting?: true;
}

export const useNoteAsks = create<{
  byConversation: Readonly<Record<string, NoteAsk>>;
  /**
   * Brief placeholder while a brand-new conversation waits for the core's first event, keyed by
   * pairingId (or mindId when no pairing is cached yet).
   */
  pendingByPairing: Readonly<Record<string, NoteAsk>>;
  /** Latest turn started per mindId, for callers such as Write notes. */
  lastByMind: Readonly<Record<string, { conversationId: string; turnId: string }>>;
  /** Terminal results keyed by turnId so callers waiting on a turn still settle after follow-ups. */
  endedByTurn: Readonly<Record<string, EndedNoteTurn>>;
  /** Finished turns the User has not yet seen, hydrated from the core. */
  unseenTurns: readonly NoteUnseenTurn[];
  /** Unmodified draft auto-restored from a failed limit turn, replaceable by explicit Edit actions. */
  restoredDraftByMind: Readonly<Record<string, { turnId: string; words: string }>>;
}>(() => ({
  byConversation: {},
  pendingByPairing: {},
  lastByMind: {},
  endedByTurn: {},
  unseenTurns: [],
  restoredDraftByMind: {},
}));

/**
 * Whether a conversation's run goes on: its request works, or one sent into it waits to be taken
 * after the request before ended (#3765). Stop stops it all.
 */
export const isGoing = (ask: NoteAsk | undefined): boolean =>
  ask !== undefined && (ask.state === "working" || ask.queued.length > 0);

/**
 * What the conversation shows of each request beyond IncarnaMind's record (#3677): its steps in
 * order, the model that answered, and how long it took, kept in the window while it is open.
 */
export interface NoteTrail {
  conversationId: string;
  mindId: string;
  state: NoteTurnEvent["state"];
  problem?: NoteTurnProblem | null;
  doing: NoteTurnEvent["doing"];
  steps: NoteStep[];
  reply?: string;
  citations?: NoteCitation[];
  model: string | null;
  startedAt: string;
  endedAt: string | null;
  fresh: boolean;
  /** This request began a new conversation after an update changed its instructions (#3653, #3847). */
  renewed: boolean;
  documentsFound: number;
  /** The AI's own mode, as it named it (#3653). */
  mode: string | null;
  /** Since when, in ms since the epoch, a question of its waits on the User; null while none does. */
  askingSince: number | null;
  /** How long, in ms, its questions waited on the User's answers before this one. */
  waitedMs: number;
  /** Paragraphs changed at once in `mindId`. */
  changed: number;
  /** Active duration in ms reported by core when the turn settled (#3977). */
  workedMs?: number;
  /** True Document reading coverage of this turn once settled (#3977). */
  reading?: NoteTurnReading | null;
  /** Every Note created or changed by this turn so far, deduplicated one per Note. */
  noteChanges?: NoteTurnChange[];
}

export const useNoteTrails = create<{ byTurn: Readonly<Record<string, NoteTrail>> }>(() => ({
  byTurn: {},
}));

const sum = (
  applied: readonly NoteChangeApplied[],
  field: "changed" | "added" | "tables" | "tablesRemoved",
) => applied.reduce((total, each) => total + (each[field] ?? 0), 0);

const changedInNote = (event: Pick<NoteTurnEvent, "mindId" | "applied">) => {
  const here = event.applied.filter((each) => each.mindId === event.mindId);
  return Math.max(0, sum(here, "changed") + sum(here, "added"));
};

function endedNoteChanges(
  finalCards: readonly NoteTurnChange[],
  priorCards: readonly NoteTurnChange[] | undefined,
): NoteTurnChange[] {
  if (!priorCards || priorCards.length === 0) return [...finalCards];
  const seen = new Set(finalCards.map((each) => each.mindId));
  const preserved: NoteTurnChange[] = [];
  for (const prior of priorCards) {
    if (prior.mindId === "" || seen.has(prior.mindId)) continue;
    seen.add(prior.mindId);
    preserved.push({
      mindId: prior.mindId,
      title: prior.title,
      changed: 0,
      added: 0,
      removed: 0,
      tablesAdded: 0,
      tablesRemoved: 0,
      waiting: 0,
      requests: prior.requests,
      waitingRequests: [],
      blockIds: prior.blockIds,
    });
  }
  return [...finalCards, ...preserved];
}

function keepTrail(event: NoteTurnEvent): void {
  const changed = changedInNote(event);
  useNoteTrails.setState((state) => {
    const was = state.byTurn[event.turnId];
    if (was && was.state !== "working" && event.state === "working") return state;
    const ended = event.state !== "working";
    const now = Date.now();
    const asking = !ended && event.questions.length > 0;
    const since = was?.askingSince ?? null;
    const noteChanges = ended
      ? endedNoteChanges(event.noteChanges ?? [], was?.noteChanges)
      : event.noteChanges && event.noteChanges.length > 0
        ? event.noteChanges
        : was?.noteChanges;
    const workedMs = event.workedMs ?? was?.workedMs;
    const reading = event.reading !== undefined ? event.reading : was?.reading;
    return {
      byTurn: {
        ...state.byTurn,
        [event.turnId]: {
          conversationId: event.conversationId,
          mindId: event.mindId,
          state: event.state,
          problem: event.problem,
          doing: ended ? (was?.doing ?? null) : event.doing,
          steps: event.steps.length === 0 && was?.endedAt ? was.steps : event.steps,
          reply: event.reply,
          citations: event.citations,
          model: event.model ?? was?.model ?? null,
          startedAt: was?.startedAt ?? event.startedAt,
          // An end told again, as a request sent meanwhile waits, ended when it was first told.
          endedAt: ended ? (was?.endedAt ?? new Date().toISOString()) : null,
          fresh: event.fresh || (was?.fresh ?? false),
          renewed: event.renewed || (was?.renewed ?? false),
          documentsFound: Math.max(event.documentsFound, was?.documentsFound ?? 0),
          mode: event.mode ?? was?.mode ?? null,
          askingSince: asking ? (since ?? now) : null,
          waitedMs: (was?.waitedMs ?? 0) + (since !== null && !asking ? now - since : 0),
          changed: ended ? changed : Math.max(changed, was?.changed ?? 0),
          ...(workedMs !== undefined && { workedMs }),
          ...(reading !== undefined && { reading }),
          ...(noteChanges !== undefined && { noteChanges }),
        },
      },
    };
  });
}

/** The turns this window asked for that haven't ended, whose changes it applies once they do. */
const askedHere = new Set<string>();
/**
 * Every request running now that this window has heard of, from whichever window it was asked: by
 * turn, the Note it writes in, the connection asked, and the changes it has made there so far
 * (#3885, #3901).
 */
const writingNow = new Map<
  string,
  { mindId: string; pairingId: string; writing: NoteChangeApplied[] }
>();
/** The tab a turn asked here came from, so its changes land on that tab's kept history (#3839). */
const askedTab = new Map<string, string>();
/**
 * By conversation, its last request that ended while another window, which asked it, was still
 * there to apply its changes: drawn as written here meanwhile (#3901).
 */
const appliedElsewhere = new Map<string, { turnId: string; writing: NoteChangeApplied[] }>();
/** What this window sent into a running request, by its turn, for when its AI takes it (#3765). */
const sentHere = new Map<string, NoteAsked>();

/** What this window asked of each request `ask` holds until its reply ends. */
export const heldAsked = (ask: NoteAsk): NoteAsked[] =>
  ask.held.flatMap((turnId) => sentHere.get(turnId) ?? []);

/** Ordered queued and held follow-up previews for a running conversation. */
export function queuedPreviewOf(
  ask: NoteAsk | undefined,
  turns: readonly NoteTurn[] | null,
): { id: string; words: string }[] {
  if (!ask) return [];
  const seen = new Set<string>();
  const items: { id: string; words: string }[] = [];
  for (const id of [...ask.queued, ...ask.held]) {
    if (id === ask.turnId || seen.has(id)) continue;
    seen.add(id);
    const words = turns?.find((each) => each.id === id)?.request ?? sentHere.get(id)?.words ?? "";
    items.push({ id, words });
  }
  return items;
}

export { turnApplied };

/**
 * Whether a change just come into `mindId` is one a running request is making there as asked: it
 * is drawn as written from its first frame, in every window, never as waiting for the User, and
 * applies with the rest of the request once it ends (#3885, #3901).
 */
export function writingAsAsked(doc: Y.Doc, mindId: string, request: string): boolean {
  if (isRequestAppliedEarly(request)) return false;
  const made = proposalRequestOf(doc, request);
  if (made?.source !== "outside-agent" || made.requested !== "edit") return false;
  const trails = useNoteTrails.getState().byTurn;
  return [...writingNow].some(
    ([turnId, each]) =>
      each.mindId === mindId &&
      each.pairingId === made.pairingId &&
      (trails[turnId]?.state ?? (askedHere.has(turnId) ? "working" : null)) === "working",
  );
}

/** The changes a running request made in the Notes open here, drawn as written or as waiting. */
function drawWriting(changes: readonly NoteChangeApplied[], writing: boolean, mindId?: string) {
  for (const editor of openMindEditors()) {
    const shows = mindIdOf(editor);
    if (mindId !== undefined && shows !== mindId) continue;
    for (const each of changes) {
      if (each.mindId === shows) drawApplying(editor, each.request, writing);
    }
  }
}

// A Note opened while a request still writes in it.
onMindEditorOpen((mindId) => {
  for (const each of writingNow.values()) drawWriting(each.writing, true, mindId);
});

/**
 * What a request's changes look like here as it is heard of: written while it runs; once it ends,
 * still written where the window that asked applies them, here or in another window open now, and
 * waiting again where none will, as when that window goes before it has.
 */
function drawHeard(event: NoteTurnEvent): void {
  if (event.state === "working") {
    if (useNoteAsks.getState().endedByTurn[event.turnId]) return;
    const writing = unappliedWritingChanges(event.turnId, event.applied);
    // A request sent into a run from another Note writes in the Note the run was asked from.
    writingNow.set(event.turnId, {
      mindId: event.mindId,
      pairingId: event.pairingId,
      writing,
    });
    drawWriting(writing, true);
    return;
  }
  const elsewhere = appliedElsewhere.get(event.conversationId);
  const ran =
    writingNow.get(event.turnId) ?? (elsewhere?.turnId === event.turnId ? elsewhere : null);
  if (!ran) return;
  writingNow.delete(event.turnId);
  appliedElsewhere.delete(event.conversationId);
  if (askedHere.has(event.turnId)) return;
  if (event.askedIn !== null && event.askedIn !== clientId) {
    // Until the window that asked applies them; told again should it go first.
    appliedElsewhere.set(event.conversationId, { turnId: event.turnId, writing: ran.writing });
    return;
  }
  drawWriting(ran.writing, false);
}

/** The background-runnable connected AI that can read `mindId`, or null. */
export function useBackgroundAgent(mindId: string): AgentPairing | null {
  const hidden = useHiddenForOwnAi();
  const agents = useNoteAgents(mindId);
  const preferredId = useNoteColumns((state) => state.selectedPairingByMind[mindId] ?? "");
  return hidden ? missingProgram.preferredAgentFor(agents, preferredId) : null;
}

export const backgroundAgentNow = (mindId: string): AgentPairing | null =>
  hiddenForOwnAiNow()
    ? missingProgram.preferredAgentFor(
        noteAgentsNow(mindId),
        useNoteColumns.getState().selectedPairingByMind[mindId] ?? "",
      )
    : null;

/** The name of the agent the Note's input runs on, or "" when none can run here. */
export const useNoteAgentName = (mindId: string): string =>
  missingProgram.shownAgentName(
    useBackgroundAgent(mindId),
    missingProgram.useMissingProgramFor(mindId),
    nameIn,
  );

/** Whether the Note shows its input: only the User's own AI asks, and one of its agents can run so. */
export const useNoteAskShown = (mindId: string): boolean =>
  missingProgram.useNoteAskShownFor(mindId, useHiddenForOwnAi(), useBackgroundAgent(mindId));

export const noteAskShownNow = (mindId: string): boolean =>
  backgroundAgentNow(mindId) !== null ||
  (hiddenForOwnAiNow() && missingProgram.missingPairingNow(mindId) !== null);

/** Active conversation id and live ask state for `mindId`'s background agent. */
export const useActiveConversation = (mindId: string) =>
  missingProgram.useActiveConversationState(
    mindId,
    useBackgroundAgent(mindId),
    useNoteColumns,
    useNoteAsks,
  );

const EMPTY_NOTE_IDS: ReadonlySet<string> = new Set();

function visibleMindIdsNow(): ReadonlySet<string> {
  const layout = useAppStore.getState().layout;
  if (!layout) return EMPTY_NOTE_IDS;
  const visible = new Set<string>();
  for (const group of layout.groups) {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId);
    if (active?.item.kind === "mind") visible.add(active.item.mindId);
  }
  return visible;
}

let unseenRefreshInFlight: Promise<void> | null = null;

function markVisibleNotesSeen(): void {
  const visible = visibleMindIdsNow();
  if (visible.size === 0) return;
  const unseen = useNoteAsks.getState().unseenTurns;
  const toMark = new Set<string>();
  for (const item of unseen) {
    if (visible.has(item.mindId)) toMark.add(item.mindId);
  }
  if (toMark.size === 0) return;
  useNoteAsks.setState((state) => ({
    unseenTurns: state.unseenTurns.filter((each) => !toMark.has(each.mindId)),
  }));
  for (const mindId of toMark) {
    void core.markNoteTurnsSeen({ mindId }).catch(useAppStore.getState().reportError);
  }
}

export function refreshUnseenTurns(): Promise<void> {
  if (unseenRefreshInFlight) return unseenRefreshInFlight;
  unseenRefreshInFlight = core
    .noteUnseenTurns()
    .then((unseenTurns) => {
      useNoteAsks.setState({ unseenTurns });
      markVisibleNotesSeen();
    })
    .catch((error: unknown) => {
      useAppStore.getState().reportError(error);
    })
    .finally(() => {
      unseenRefreshInFlight = null;
    });
  return unseenRefreshInFlight;
}

export function useOtherNoteNotices(currentMindId: string): NoteUnseenTurn[] {
  const unseen = useNoteAsks((state) => state.unseenTurns);
  return unseen.filter((each) => each.mindId !== "" && each.mindId !== currentMindId);
}

export function dismissOtherNoteNotice(notice: NoteUnseenTurn, clearSidebar = true): void {
  useNoteAsks.setState((state) => ({
    unseenTurns: state.unseenTurns.filter(
      (each) => each.turnId !== notice.turnId && each.mindId !== notice.mindId,
    ),
  }));
  void core.markNoteTurnsSeen({ turnId: notice.turnId }).catch(useAppStore.getState().reportError);
  if (clearSidebar) {
    const mindIds = [
      ...notice.made.map((each) => each.mindId),
      ...notice.waiting.map((each) => each.mindId),
      ...(notice.changed > 0 ? [notice.mindId] : []),
    ];
    if (mindIds.length > 0) {
      void import("./agentNotes").then(({ dismissAgentNote }) => {
        for (const id of mindIds) dismissAgentNote(id);
      });
    }
  }
}

export function openOtherNoteNotice(notice: NoteUnseenTurn): void {
  useNoteAsks.setState((state) => ({
    unseenTurns: state.unseenTurns.filter(
      (each) => each.turnId !== notice.turnId && each.mindId !== notice.mindId,
    ),
  }));
  void core.markNoteTurnsSeen({ mindId: notice.mindId }).catch(useAppStore.getState().reportError);
  setSelectedPairingForMind(notice.mindId, notice.pairingId);
  selectConversation(notice.pairingId, notice.conversationId);
  useAppStore.getState().openMind(notice.mindId);
  openColumnAt(notice.turnId);
}

export function clearRestoredDraft(mindId: string): void {
  if (!(mindId in useNoteAsks.getState().restoredDraftByMind)) return;
  useNoteAsks.setState((state) => {
    const { [mindId]: _gone, ...rest } = state.restoredDraftByMind;
    return { restoredDraftByMind: rest };
  });
}

export function consumeRestoredDraft(mindId: string, currentDraft: string): boolean {
  const restored = useNoteAsks.getState().restoredDraftByMind[mindId];
  if (!restored || restored.words !== currentDraft) return false;
  clearRestoredDraft(mindId);
  return true;
}

/**
 * Note ids whose latest write or edit is currently shown by an open Note's composer line, so the
 * sidebar status does not repeat the same event while that Note is open.
 */
export function useComposerShownNoteIds(): ReadonlySet<string> {
  const layout = useAppStore((state) => state.layout);
  const hidden = useHiddenForOwnAi();
  const runsHere = useOwnAiRunsHere();
  const byMind = useAgentsByMind();
  const activeByPairing = useNoteColumns((state) => state.activeByPairing);
  const byConversation = useNoteAsks((state) => state.byConversation);
  const unseenTurns = useNoteAsks((state) => state.unseenTurns);
  if (!hidden || !layout) return EMPTY_NOTE_IDS;
  let shown: Set<string> | null = null;
  let hasOpenComposer = false;
  const collect = (
    item:
      | {
          state: string;
          mindId: string;
          changed: number;
          made: readonly { mindId: string }[];
          waiting: readonly { mindId: string }[];
        }
      | undefined,
  ) => {
    if (!item || (item.state !== "landed" && item.state !== "stopped")) return;
    shown ??= new Set();
    for (const made of item.made) shown.add(made.mindId);
    for (const wait of item.waiting) shown.add(wait.mindId);
    if (item.changed > 0 && item.mindId) shown.add(item.mindId);
  };
  for (const group of layout.groups) {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId);
    if (active?.item.kind !== "mind") continue;
    const agent = (byMind[active.item.mindId] ?? []).find((each) =>
      runsInBackground(each, runsHere),
    );
    if (!agent) continue;
    hasOpenComposer = true;
    const conversationId = activeByPairing[agent.id];
    if (conversationId) collect(byConversation[conversationId]);
  }
  if (hasOpenComposer) {
    for (const notice of unseenTurns) collect(notice);
  }
  return shown ?? EMPTY_NOTE_IDS;
}

const putConversation = (conversationId: string, ask: NoteAsk | null) =>
  useNoteAsks.setState((state) => {
    const { [conversationId]: _gone, ...rest } = state.byConversation;
    return { byConversation: ask ? { ...rest, [conversationId]: ask } : rest };
  });

const putPending = (key: string, ask: NoteAsk | null) =>
  useNoteAsks.setState((state) => {
    const { [key]: _gone, ...rest } = state.pendingByPairing;
    return { pendingByPairing: ask ? { ...rest, [key]: ask } : rest };
  });

const nameOf = (mindId: string, pairingId: string) => {
  const pairing = noteAgentsNow(mindId).find((each) => each.id === pairingId);
  if (pairing) return nameIn(pairing);
  return (
    useNoteConversations.getState().list.find((each) => each.pairingId === pairingId)?.agent ??
    "Claude Code"
  );
};

function heard(event: NoteTurnEvent): void {
  keepTrail(event);
  drawHeard(event);
  const changedHere = changedInNote(event);
  if (event.state !== "working") {
    useNoteAsks.setState((state) => patchEndedTurn(state, event, changedHere));
  }
  const was = useNoteAsks.getState().byConversation[event.conversationId];
  // While a request works, the line is its own; the one its AI takes next, sent meanwhile, follows
  // it at once, as the earlier one may end a moment later, once a call of it still running has, and
  // never takes the line back (#3765).
  const shown =
    !was ||
    (was.turnId === null &&
      (was.state !== "working" || event.startedAt >= (was.startedAt ?? ""))) ||
    was.turnId === event.turnId ||
    ((was.state !== "working" || was.queued.includes(event.turnId)) &&
      (was.startedAt === null || event.startedAt >= was.startedAt));
  if (!shown) {
    // Not the line's, an ended or landed request asked here still has its changes applied.
    if (event.state !== "working") applyEnded(event);
    else if (event.doing?.kind === "landed" && event.doing.what === "written") applyLanded(event);
    return;
  }
  // A turn that ended stays ended: nothing of it said later takes it back to working (#4313).
  if (event.state === "working" && useNoteAsks.getState().endedByTurn[event.turnId]) return;
  // Stopped, the request leaves no reply (#3677); what it wrote here before Stop stays, with its
  // line and Undo, as at an end (ADR-0034).
  const changedOwn = (event.noteChanges ?? []).some((each) => each.mindId === event.mindId);
  const tablesHere = sum(
    event.applied.filter((each) => each.mindId === event.mindId),
    "tables",
  );
  const waitingHere = event.waiting.find((each) => each.mindId === event.mindId)?.count ?? 0;
  if (
    event.state === "stopped" &&
    changedHere === 0 &&
    !changedOwn &&
    tablesHere === 0 &&
    waitingHere === 0
  ) {
    putConversation(event.conversationId, null);
    applyEnded(event);
    return;
  }
  const keptAsked =
    was?.turnId === event.turnId
      ? was.asked
      : (sentHere.get(event.turnId) ?? { words: "", quote: "", selection: null });
  const nextAsk: NoteAsk = {
    conversationId: event.conversationId,
    mindId: event.mindId,
    turnId: event.turnId,
    pairingId: event.pairingId,
    agent: was?.agent || nameOf(event.mindId, event.pairingId),
    state: event.state,
    doing: event.state === "working" ? event.doing : null,
    startedAt: event.startedAt,
    problem: event.problem,
    ...(event.limit && { limit: event.limit }),
    versions: event.versions ?? null,
    reply: event.state === "stopped" ? "" : event.reply,
    ...(event.state !== "stopped" && event.newest !== undefined && { newest: event.newest }),
    citations: event.state === "stopped" ? [] : event.citations,
    checkDoc: event.state === "stopped" ? null : event.checkDoc,
    changed: changedHere,
    waiting: event.waiting,
    made: event.made,
    fresh: event.fresh,
    quiet: event.state === "working" && event.quiet,
    documentsFound: event.documentsFound,
    questions: event.state === "working" ? event.questions : [],
    mode: event.state === "working" && event.modeNew ? event.mode : null,
    queued: event.queued,
    ...(event.endedAtAsk && { endedAtAsk: true }),
    held: event.held,
    ...(event.reading !== undefined && { reading: event.reading }),
    ...(shouldKeepStopping(was, event) && { stopping: true as const }),
    asked: keptAsked,
  };
  putConversation(event.conversationId, nextAsk);
  const blank =
    event.state === "working"
      ? [...startingBlanks].find(
          (each) =>
            each.pairingId === event.pairingId &&
            each.mindId === event.mindId &&
            each.adoptedConversationId === null &&
            !each.knownConversationIds.has(event.conversationId) &&
            (event.askedIn === null || event.askedIn === clientId),
        )
      : undefined;
  if (blank) {
    blank.adoptedConversationId = event.conversationId;
    selectConversation(event.pairingId, event.conversationId);
    if (useNoteAsks.getState().pendingByPairing[event.pairingId]?.turnId === null) {
      putPending(event.pairingId, null);
    }
  }
  if (event.state !== "working") {
    if (event.mindId && visibleMindIdsNow().has(event.mindId)) {
      void core
        .markNoteTurnsSeen({ mindId: event.mindId })
        .catch(useAppStore.getState().reportError);
    } else {
      void refreshUnseenTurns();
    }
  }
  if (
    event.state === "failed" &&
    event.problem === "plan-limit" &&
    askedHere.has(event.turnId) &&
    keptAsked.words.trim() !== "" &&
    (useNoteColumns.getState().draftByMind[event.mindId] ?? "").trim() === ""
  ) {
    setNoteDraft(event.mindId, keptAsked.words);
    useNoteAsks.setState((state) => ({
      restoredDraftByMind: {
        ...state.restoredDraftByMind,
        [event.mindId]: { turnId: event.turnId, words: keptAsked.words },
      },
    }));
  }
  // A second window that opened with zero conversations adopts the first one started elsewhere (#3937).
  const cols = useNoteColumns.getState();
  if (
    !was &&
    (cols.activeByPairing[event.pairingId] ?? null) === null &&
    cols.adoptFirstByPairing[event.pairingId] &&
    !cols.draftByMind[event.mindId]?.trim()
  ) {
    selectConversation(event.pairingId, event.conversationId);
  }
  if (event.state !== "working") applyEnded(event);
  else if (event.doing?.kind === "landed" && event.doing.what === "written") applyLanded(event);
}

// Early apply during the closing turn is off until cross-tab, ownership, and pending-proposal orders are solved (#4213).
const EARLY_APPLY_ON_LANDED = false;

function applyLanded(event: NoteTurnEvent): void {
  if (!EARLY_APPLY_ON_LANDED) return;
  if (!askedHere.has(event.turnId)) return;
  applyTurnChanges(event, askedTab.get(event.turnId), { early: true });
}

/** An ended request asked in this window: its changes in the Notes, applied here once. */
function applyEnded(event: NoteTurnEvent): void {
  if (!askedHere.delete(event.turnId)) return;
  const askedTabId = askedTab.get(event.turnId);
  askedTab.delete(event.turnId);
  sentHere.delete(event.turnId);
  if (event.fresh) useNotices.getState().confirm("noteAsk.fresh");
  applyTurnChanges(event, askedTabId);
  finishTurnApplyTracking(event.turnId);
}

let listening = false;
export function listen(): void {
  if (listening) return;
  listening = true;
  void refreshUnseenTurns();
  useAppStore.subscribe((state, previous) => {
    if (state.layout !== previous.layout) markVisibleNotesSeen();
  });
  core.on("agents.noteTurn", heard);
  core.on("agents.noteConversationsChanged", (changed) => {
    void refreshNoteConversations().catch(useAppStore.getState().reportError);
    void refreshUnseenTurns();
    if (changed.conversationId) {
      const cols = useNoteColumns.getState();
      const cached = cols.turnsCache?.conversationId === changed.conversationId;
      if (Object.values(cols.activeByPairing).includes(changed.conversationId) || cached) {
        useNoteColumns.setState((state) => ({
          changed: state.changed + 1,
          ...(state.turnsCache?.conversationId === changed.conversationId && !state.open
            ? { turnsCache: null }
            : {}),
        }));
      }
    }
  });
}

connectNoteAskState({
  listen,
  hasAsk: (conversationId) => Boolean(useNoteAsks.getState().byConversation[conversationId]),
  dropAsk: (conversationId) => putConversation(conversationId, null),
  heard,
});

export interface AskInNoteOptions {
  tabId?: string;
  /** Explicit conversation to continue; null starts a fresh one; absent uses the active one. */
  conversationId?: string | null;
  pairingId?: string;
  /** Explicit purpose carried from the control that sent the request (#4267). */
  purpose?: NoteRequestPurpose;
  mode?: NoteMode;
  /** True when the User explicitly typed into a running conversation from another Note (#3731). */
  intoRunning?: boolean;
  /** Send into the running request at once instead of holding until its reply ends (#3765). */
  now?: boolean;
  /** Receives the started/queued turn metadata when a request is accepted by core (#3655). */
  onTurn?: (info: { conversationId: string; turnId: string; status: "queued" | "working" }) => void;
}

interface StartingBlank {
  pairingId: string;
  mindId: string;
  knownConversationIds: ReadonlySet<string>;
  adoptedConversationId: string | null;
}

/** Blank Sends in flight, matched by Note, pairing, window, and fresh conversation id (#4113). */
const startingBlanks = new Set<StartingBlank>();

/**
 * Sends a request typed at the Note's foot. "sent": a request of the conversation runs, and this
 * one is held until its reply ends, about the whole Note, or with `now` goes into that run at once
 * (#3765). "busy": one runs, and this one, about words selected or targeting another Note without
 * joining the locked run, is not sent; a line says so. "link": no agent can run it in the
 * background now, and the caller asks by the link instead.
 */
export async function askInNote(
  mindId: string,
  asked: NoteAsked,
  optionsOrTab?: string | AskInNoteOptions,
): Promise<"started" | "sent" | "busy" | "problem" | "link" | "kept-unsent"> {
  listen();
  const opts: AskInNoteOptions =
    typeof optionsOrTab === "string" ? { tabId: optionsOrTab } : (optionsOrTab ?? {});
  const { tabId } = opts;
  const purpose = opts.purpose ?? asked.purpose;
  const recordedAsked: NoteAsked =
    purpose !== undefined && asked.purpose === undefined ? { ...asked, purpose } : asked;
  const agent = backgroundAgentNow(mindId) ?? missingProgram.missingPairingNow(mindId);
  const cols = useNoteColumns.getState();
  const pairingId = opts.pairingId ?? agent?.id;
  const pendingKey = pairingId ?? mindId;
  const liveActive =
    pairingId && cols.seeded[pairingId] ? (cols.activeByPairing[pairingId] ?? null) : undefined;
  const targetConversationId = opts.conversationId !== undefined ? opts.conversationId : liveActive;
  // A new request brings the newest back into view in the column.
  useNoteColumns.setState({ at: null });

  const before =
    typeof targetConversationId === "string"
      ? useNoteAsks.getState().byConversation[targetConversationId]
      : useNoteAsks.getState().pendingByPairing[pendingKey];
  const sending = isGoing(before)
    ? null
    : sendingAsk(
        mindId,
        typeof targetConversationId === "string" ? targetConversationId : null,
        recordedAsked,
      );
  if (sending) {
    if (typeof targetConversationId === "string") putConversation(targetConversationId, sending);
    else putPending(pendingKey, sending);
  }
  const startingBlank: StartingBlank | null =
    targetConversationId === null && !opts.intoRunning && pairingId !== undefined
      ? {
          pairingId,
          mindId,
          knownConversationIds: new Set([
            ...Object.keys(useNoteAsks.getState().byConversation),
            ...useNoteConversations.getState().list.map((each) => each.id),
          ]),
          adoptedConversationId: null,
        }
      : null;
  const unsent = (clearWorking = false) => {
    if (!sending) return;
    if (typeof targetConversationId === "string") {
      const current = useNoteAsks.getState().byConversation[targetConversationId];
      if (current === sending) {
        putConversation(targetConversationId, before ?? null);
      } else if (clearWorking && current?.state === "working") {
        putConversation(targetConversationId, null);
      }
    } else {
      const curPending = useNoteAsks.getState().pendingByPairing[pendingKey];
      if (
        curPending === sending ||
        (curPending?.turnId === null && curPending.startedAt === sending.startedAt)
      ) {
        putPending(pendingKey, before ?? null);
      }
      if (clearWorking && startingBlank?.adoptedConversationId) {
        const adoptedId = startingBlank.adoptedConversationId;
        if (useNoteAsks.getState().byConversation[adoptedId]?.state === "working") {
          putConversation(adoptedId, null);
        }
      }
    }
  };
  if (startingBlank) startingBlanks.add(startingBlank);
  let start: Awaited<ReturnType<typeof core.askInNote>>;
  try {
    start = await core.askInNote({
      mindId,
      words: asked.words,
      clientId,
      ...(pairingId !== undefined && { pairingId }),
      ...(purpose !== undefined && { purpose }),
      ...(targetConversationId !== undefined && { conversationId: targetConversationId }),
      ...(opts.intoRunning === true && { intoRunning: true }),
      ...(opts.mode !== undefined && { mode: opts.mode }),
      ...(asked.quote !== "" && { quote: asked.quote }),
      ...(asked.selection && { selection: asked.selection }),
      ...(asked.caret && !asked.selection && { caret: asked.caret }),
      ...(asked.fixAsk === true && { fixAsk: true }),
      ...(asked.fix !== undefined && { fix: asked.fix }),
      ...(asked.composed !== undefined && { composed: asked.composed }),
      ...(asked.reviseProposal !== undefined && { reviseProposal: asked.reviseProposal }),
    });
  } catch (error) {
    unsent();
    if (pairingId !== undefined) void preloadAgentsToAsk(mindId);
    throw error;
  } finally {
    if (startingBlank) startingBlanks.delete(startingBlank);
  }
  if (start.kind === "link") unsent(true);
  else if (start.kind === "busy" || start.kind === "sent") unsent();
  if (start.kind === "link" || start.kind === "busy") {
    if (start.kind === "busy") {
      useNotices
        .getState()
        .confirm("noteAsk.busy", { agent: nameIn(start.pairing) }, { look: true });
    }
    return start.kind;
  }
  if (start.kind === "sent") {
    missingProgram.clearAfterSend(mindId);
    if (start.pairing.id !== agent?.id) void preloadAgentsToAsk(mindId);
    if (useNoteColumns.getState().activeByPairing[start.pairing.id] !== start.conversationId) {
      selectConversation(start.pairing.id, start.conversationId);
    }
    if (!useNoteAsks.getState().endedByTurn[start.turnId]) {
      askedHere.add(start.turnId);
      if (tabId) askedTab.set(start.turnId, tabId);
      sentHere.set(start.turnId, recordedAsked);
      const patched = patchHeldTurn(useNoteAsks.getState(), start.conversationId, start.turnId);
      if (patched) useNoteAsks.setState(patched);
    }
    if (opts.now) await sendNowInNote(start.conversationId, start.turnId);
    opts.onTurn?.({ conversationId: start.conversationId, turnId: start.turnId, status: "queued" });
    return "sent";
  }
  const conversationId =
    start.kind === "started"
      ? start.conversationId
      : (start.conversationId ??
        (typeof targetConversationId === "string" ? targetConversationId : null));
  const base: NoteAsk = {
    conversationId,
    mindId,
    turnId: start.kind === "started" ? start.turnId : (start.turnId ?? null),
    pairingId: start.pairing.id,
    agent: nameIn(start.pairing),
    ...(start.pairing.client && { client: start.pairing.client }),
    state: start.kind === "started" ? "working" : "failed",
    doing: null,
    startedAt: start.kind === "started" ? (sending?.startedAt ?? new Date().toISOString()) : null,
    problem: start.kind === "problem" ? start.problem : null,
    versions: start.kind === "problem" ? (start.versions ?? null) : null,
    reply: "",
    citations: [],
    checkDoc: null,
    changed: 0,
    waiting: [],
    made: [],
    fresh: false,
    quiet: false,
    documentsFound: 0,
    questions: [],
    mode: null,
    queued: [],
    held: [],
    asked: recordedAsked,
  };
  const alreadyEnded =
    start.kind === "started" && useNoteAsks.getState().endedByTurn[start.turnId] !== undefined;
  if (conversationId !== null) {
    const current = useNoteAsks.getState().byConversation[conversationId];
    if (alreadyEnded) {
      if (sending && current === sending) putConversation(conversationId, null);
    } else if (current?.turnId !== base.turnId || base.turnId === null) {
      putConversation(conversationId, base);
    } else {
      putConversation(conversationId, { ...current, asked: recordedAsked });
    }
    if (useNoteAsks.getState().pendingByPairing[pendingKey]?.turnId === null)
      putPending(pendingKey, null);
  } else putPending(pendingKey, base);
  if (start.kind === "problem") {
    if (conversationId !== null) selectConversation(start.pairing.id, conversationId);
    missingProgram.recordProblemOutcome(
      mindId,
      start.problem,
      start.pairing,
      conversationId,
      base,
      () => preloadAgentsToAsk(mindId),
    );
    const hasQueuedOrTyped =
      start.hadQueued === true ||
      (useNoteColumns.getState().draftByMind[mindId] ?? "").trim() !== "";
    return hasQueuedOrTyped ? "kept-unsent" : "problem";
  }
  missingProgram.clearAfterSend(mindId);
  clearRestoredDraft(mindId);
  if (start.pairing.id !== agent?.id) void preloadAgentsToAsk(mindId);
  if (sending) {
    if (typeof targetConversationId === "string") {
      if (
        targetConversationId !== start.conversationId &&
        useNoteAsks.getState().byConversation[targetConversationId] === sending
      ) {
        putConversation(targetConversationId, null);
      }
    } else if (useNoteAsks.getState().pendingByPairing[pendingKey]?.turnId === null) {
      putPending(pendingKey, null);
    }
  }
  selectConversation(start.pairing.id, start.conversationId);
  if (!alreadyEnded) {
    askedHere.add(start.turnId);
    sentHere.set(start.turnId, recordedAsked);
    if (!writingNow.has(start.turnId))
      writingNow.set(start.turnId, { mindId, pairingId: start.pairing.id, writing: [] });
    if (tabId) askedTab.set(start.turnId, tabId);
  }
  useNoteAsks.setState((state) => ({
    lastByMind: {
      ...state.lastByMind,
      [mindId]: { conversationId: start.conversationId, turnId: start.turnId },
    },
  }));
  opts.onTurn?.({ conversationId: start.conversationId, turnId: start.turnId, status: "working" });
  return start.kind;
}

/** A request as it is sent, before the core answers: working, on the agent the Note's input runs. */
function sendingAsk(
  mindId: string,
  conversationId: string | null,
  asked: NoteAsked,
): NoteAsk | null {
  const agent = backgroundAgentNow(mindId) ?? missingProgram.missingPairingNow(mindId);
  if (!agent) return null;
  return {
    conversationId,
    mindId,
    turnId: null,
    pairingId: agent.id,
    agent: nameIn(agent),
    state: "working",
    doing: null,
    startedAt: new Date().toISOString(),
    problem: null,
    versions: null,
    reply: "",
    citations: [],
    checkDoc: null,
    changed: 0,
    waiting: [],
    made: [],
    fresh: false,
    quiet: false,
    documentsFound: 0,
    questions: [],
    mode: null,
    queued: [],
    held: [],
    asked,
  };
}

export const stopInNote = (conversationIdOrMindId: string): Promise<void> => {
  useNoteAsks.setState((state) => markStoppingAsks(state, conversationIdOrMindId));
  return core.stopInNote(conversationIdOrMindId);
};

/** The held messages whose editor is open in this window, which ⌘↵ in the input leaves alone. */
const editingHere = new Set<string>();

const readAgain = () => useNoteColumns.setState((state) => ({ changed: state.changed + 1 }));

/**
 * Removes a request of the conversation that was never sent, or a message held for it, and reads
 * the conversation again.
 */
export async function discardInNote(conversationId: string, turnId: string): Promise<boolean> {
  editingHere.delete(turnId);
  const discarded = await core.discardInNote(conversationId, turnId);
  await applyDiscardedTurn(
    core,
    conversationId,
    turnId,
    heard,
    () => {
      for (const map of [writingNow, sentHere, askedTab, askedHere]) map.delete(turnId);
    },
    useNoteAsks.setState,
    discarded,
  );
  readAgain();
  return discarded;
}

const discarding = new Set<string>();

/**
 * Discards a "Not sent" message and puts it on the app's Undo line so Undo brings it back in place (#3815).
 */
export async function discardUnsentInNote(
  conversationId: string,
  turn: { id: string; request: string },
): Promise<void> {
  if (discarding.has(turn.id)) return;
  discarding.add(turn.id);
  const activePairing = Object.entries(useNoteColumns.getState().activeByPairing).find(
    ([, id]) => id === conversationId,
  )?.[0];
  try {
    if (!(await discardInNote(conversationId, turn.id))) return;
    let retriedRestore = false;
    useUndo.getState().push({
      said: (t) => t("noteColumn.discarded"),
      name: (t) => t("undo.name.discardMessage"),
      undo: async () => {
        let result: Awaited<ReturnType<typeof core.restoreDiscardedInNote>>;
        try {
          result = await core.restoreDiscardedInNote(conversationId, turn.id, turn.request);
        } catch (error) {
          const refusal = restoreRefusalOf(error, retriedRestore);
          retriedRestore = true;
          throw new UndoRefused(refusal.reason, null, refusal.keep);
        }
        retriedRestore = false;
        if (result === "already-restored") {
          readAgain();
          throw new UndoRefused((t) => t("noteColumn.discarded.alreadyBack"), null);
        }
        if (result === "gone") throw new UndoRefused((t) => t("noteColumn.discarded.gone"), null);
        useNoteAsks.setState((state) => patchDiscardedTurn(state, conversationId, turn.id, true));
        if (activePairing && useNoteColumns.getState().activeByPairing[activePairing] === null) {
          selectConversation(activePairing, conversationId);
        }
        readAgain();
      },
      redo: async () => {
        retriedRestore = false;
        await discardInNote(conversationId, turn.id);
      },
    });
  } finally {
    discarding.delete(turn.id);
  }
}

/** Sends a message held for the conversation at once (#3765), and reads the conversation again. */
export async function sendNowInNote(conversationId: string, turnId: string): Promise<void> {
  editingHere.delete(turnId);
  await core.sendNowInNote(conversationId, turnId);
  readAgain();
}

/** ⌘↵ in an empty input: the oldest message held for the conversation goes now, unless its editor is open. */
export async function sendOldestNow(conversationId: string): Promise<boolean> {
  const turnId = useNoteAsks
    .getState()
    .byConversation[conversationId]?.held.find((each) => !editingHere.has(each));
  if (turnId === undefined) return false;
  await sendNowInNote(conversationId, turnId);
  return true;
}

/**
 * Opens or closes a held message's editor in this window (#3765): while it is open the message
 * isn't sent. Whether the message was still held; if not, it has gone, and the conversation is
 * read again to show it so, as it is once the editor closes.
 */
export async function editHeldInNote(
  conversationId: string,
  turnId: string,
  edit: NoteHeldEdit,
): Promise<boolean> {
  const held = await core.editHeldInNote({ conversationId, turnId, clientId, edit });
  if (edit.kind === "open" && held) editingHere.add(turnId);
  else {
    editingHere.delete(turnId);
    if (edit.kind === "save" && held) {
      const prior = sentHere.get(turnId);
      // As the core keeps it: a Check whose words became another question is that question (#4343).
      const purpose =
        prior?.purpose?.kind === "check" && prior.words.trim() !== edit.words.trim()
          ? undefined
          : prior?.purpose;
      sentHere.set(turnId, {
        words: edit.words,
        quote: "",
        selection: null,
        ...(purpose && { purpose }),
      });
    }
    readAgain();
  }
  return held;
}

/**
 * Sends a request of the conversation again, by the link where no agent runs it in the background
 * now, as the input's Send does. Whether it went.
 */
export async function askAgainInNote(
  mindId: string,
  asked: NoteAsked,
  conversationId?: string | null,
): Promise<boolean> {
  const currentDraft = useNoteColumns.getState().draftByMind[mindId] ?? "";
  const clearedKeptDraft = currentDraft.trim() !== "" && currentDraft.trim() === asked.words.trim();
  if (clearedKeptDraft) setNoteDraft(mindId, "");
  try {
    const went = await askInNote(mindId, asked, {
      ...(conversationId !== undefined && { conversationId }),
    });
    const ok =
      went === "started" ||
      went === "sent" ||
      (went === "link" &&
        (await askFirstAgent(mindId, { kind: "question", text: asked.words })) === "asked");
    if (
      !ok &&
      clearedKeptDraft &&
      (useNoteColumns.getState().draftByMind[mindId] ?? "").trim() === ""
    ) {
      setNoteDraft(mindId, currentDraft);
    }
    return ok;
  } catch (error) {
    if (clearedKeptDraft && (useNoteColumns.getState().draftByMind[mindId] ?? "").trim() === "") {
      setNoteDraft(mindId, currentDraft);
    }
    throw error;
  }
}

/** The requests never sent that are being sent again: a second press sends nothing more. */
const resending = new Set<string>();

/** Fields stored on a `NoteTurn` that describe how its request was asked (#4267). */
export type StoredTurnAsk = Pick<NoteTurn, "request" | "quote" | "purpose">;

/**
 * Rebuilds a `NoteAsked` from a stored turn, keeping every stored ask field (`request`, `quote`,
 * `purpose`). Turns asked about selected words keep only the quote, not where they sit in the Note,
 * so they return `null` unless `allowQuoted` is set: `"clear"` for not-sent Send (re-sends the
 * words without the quote, as on `main`), or `"keep"` for `OtherNoteActivityLine` (keeps the quote
 * with the request, as on `main`).
 */
export function askedFromTurn(
  turn: StoredTurnAsk | null | undefined,
  options?: { allowQuoted?: "clear" | "keep" },
): NoteAsked | null {
  if (!turn || turn.request === "") return null;
  if (!options?.allowQuoted && turn.quote !== "") return null;
  return {
    words: turn.request,
    quote: options?.allowQuoted === "keep" ? turn.quote : "",
    selection: null,
    ...(turn.purpose && { purpose: turn.purpose }),
  };
}

/**
 * Sends a request that was never sent as a new one, by the link where no agent runs it here;
 * once it goes, the one not sent goes.
 */
export async function sendUnsent(
  conversationId: string,
  mindId: string,
  turn: Pick<NoteTurn, "id" | "request"> & Partial<Pick<NoteTurn, "quote" | "purpose">>,
) {
  if (resending.has(turn.id)) return;
  resending.add(turn.id);
  try {
    const asked = askedFromTurn(
      {
        request: turn.request,
        quote: turn.quote ?? "",
        ...(turn.purpose && { purpose: turn.purpose }),
      },
      { allowQuoted: "clear" },
    );
    if (asked && (await askAgainInNote(mindId, asked, conversationId))) {
      await discardInNote(conversationId, turn.id);
    }
  } finally {
    resending.delete(turn.id);
  }
}

/** Answers what the User's own AI asks in the conversation (#3653). */
export const answerInNote = (conversationId: string, questionId: string, answer: NoteAnswer) =>
  core.answerInNote(conversationId, questionId, answer).catch(useAppStore.getState().reportError);

/**
 * A window opened while a request runs hears of it, and of what its AI asks, from the core: a
 * waiting question tells nothing more until it is answered (#3653).
 */
export async function seedRunning(conversationId: string): Promise<void> {
  if (useNoteAsks.getState().byConversation[conversationId]) return;
  listen();
  const now = await core.noteTurnNow(conversationId);
  if (now && !useNoteAsks.getState().byConversation[conversationId]) heard(now);
}

/** Builds a `NoteAsk` view from a stored failed/unsent `NoteTurn` so failure copy and actions match live, after reload, and after restart. */
export function askFromStoredTurn(
  turn: NoteTurn,
  conversationId: string | null,
  fallbackAgent: string,
  fallbackPairingId: string,
): NoteAsk {
  return {
    conversationId,
    mindId: turn.mindId,
    turnId: turn.id,
    pairingId: turn.pairingId ?? fallbackPairingId,
    agent: turnAgentName(turn, fallbackAgent),
    ...(turn.client && { client: turn.client }),
    state: turn.outcome === "stopped" ? "stopped" : "failed",
    doing: null,
    startedAt: turn.at,
    problem: turn.problem,
    ...(turn.limit && { limit: turn.limit }),
    versions: turn.versions ?? null,
    reply: turn.reply,
    citations: turn.citations,
    checkDoc: turn.checkDoc,
    changed: turn.changedCount,
    waiting: [],
    made: [],
    fresh: false,
    quiet: false,
    documentsFound: 0,
    questions: [],
    mode: turn.mode,
    queued: [],
    held: [],
    ...(turn.endedAtAsk && { endedAtAsk: true }),
    asked: askedFromTurn(turn) ?? {
      words: "",
      quote: "",
      selection: null,
      ...(turn.purpose && { purpose: turn.purpose }),
    },
  };
}

/** Builds a `NoteAsk` view from a core `NoteUnseenTurn` for `OtherNoteActivityLine`. */
export function askFromUnseenTurn(notice: NoteUnseenTurn): NoteAsk {
  return {
    conversationId: notice.conversationId,
    mindId: notice.mindId,
    turnId: notice.turnId,
    pairingId: notice.pairingId,
    agent: notice.agent,
    ...(notice.client && { client: notice.client }),
    state: notice.state,
    doing: null,
    startedAt: notice.at,
    problem: notice.problem,
    ...(notice.limit && { limit: notice.limit }),
    versions: notice.versions ?? null,
    reply: notice.reply,
    ...(notice.newest !== undefined && { newest: notice.newest }),
    citations: [],
    checkDoc: null,
    changed: notice.changed,
    waiting: notice.waiting,
    made: notice.made,
    fresh: false,
    quiet: false,
    documentsFound: 0,
    questions: [],
    mode: null,
    queued: [],
    held: [],
    ...(notice.endedAtAsk && { endedAtAsk: true }),
    asked: askedFromTurn(notice, { allowQuoted: "keep" }) ?? {
      words: "",
      quote: notice.quote,
      selection: null,
      ...(notice.purpose && { purpose: notice.purpose }),
    },
  };
}

export async function allowAndAskAgain(
  mindId: string,
  conversationId: string | null,
  turn?: StoredTurnAsk,
  fallbackPairingId?: string,
): Promise<void> {
  const state = useNoteAsks.getState();
  const agent = backgroundAgentNow(mindId) ?? missingProgram.missingPairingNow(mindId);
  const ask =
    conversationId !== null
      ? state.byConversation[conversationId]
      : ((agent ? state.pendingByPairing[agent.id] : undefined) ?? state.pendingByPairing[mindId]);
  const pairingId = ask?.pairingId ?? fallbackPairingId ?? agent?.id ?? "";
  if (!pairingId) return;
  const asked = ask ? askedAgain(ask, turn) : askedFromTurn(turn);
  await core.updateAgent(pairingId, { propose: true });
  if (asked) await askAgainInNote(ask?.mindId || mindId, asked, conversationId);
  else clearNoteAsk(conversationId, mindId, pairingId);
}

/**
 * What sending the last request again sends: as this window asked it, or from its turn's record.
 * The record keeps the words a request was about, not where they are: sent again without them,
 * its changes would no longer be held to them, so such a request is left for the User to ask
 * (null).
 */
export const askedAgain = (ask: NoteAsk, turn?: StoredTurnAsk): NoteAsked | null =>
  ask.asked.words !== "" ? ask.asked : askedFromTurn(turn);

/**
 * A selection toolbar action sent as a request of the Note's input (ADR-0034), with the words
 * selected as its context. "link": no agent runs it in the background now, and the caller hands
 * the selection over by the link as before; "none": nothing is selected; "busy": a request is
 * still running, and this one is not sent.
 */
export async function askFromSelection(
  state: EditorState,
  mindId: string,
  words: string,
  composed?: NoteComposedRequest,
): Promise<"started" | "problem" | "link" | "none" | "busy"> {
  const asks = useNoteAsks.getState();
  const agent = backgroundAgentNow(mindId) ?? missingProgram.missingPairingNow(mindId);
  const cols = useNoteColumns.getState();
  const activeId = agent ? (cols.activeByPairing[agent.id] ?? null) : null;
  const lastConvId = asks.lastByMind[mindId]?.conversationId;
  // Words selected can't go into the run going, whose AI takes no new selection mid-run (#3765):
  // this one waits for Stop.
  const running =
    (activeId !== null ? asks.byConversation[activeId] : undefined) ??
    (lastConvId ? asks.byConversation[lastConvId] : undefined) ??
    (agent ? asks.pendingByPairing[agent.id] : undefined) ??
    asks.pendingByPairing[mindId];
  if (running && isGoing(running)) {
    useNotices.getState().confirm("noteAsk.busy", { agent: running.agent }, { look: true });
    return "busy";
  }
  const selected = selectedForRequest(state);
  if (!selected) return "none";
  if (refuseLongSelection(selected.quote, useAppStore.getState().reportError)) return "problem";
  // The core sends no request about words selected into a run: a run another window began
  // meanwhile makes it "busy", never "sent".
  try {
    const went = await askInNote(
      mindId,
      {
        words,
        quote: selected.quote,
        selection: selected.selection,
        ...(composed !== undefined && { composed }),
      },
      {
        ...(agent && cols.seeded[agent.id] && { conversationId: activeId }),
        ...(agent && { pairingId: agent.id }),
      },
    );
    return went === "sent" ? "busy" : went === "kept-unsent" ? "problem" : went;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return "problem";
  }
}

/**
 * The first `selector` inside the closest ancestor of `from` that has one: with one Note open in two
 * groups, the one in `from`'s own group (#3988).
 */
export function nearestTo<T extends Element>(from: Element | null, selector: string): T | null {
  for (let at = from?.parentElement ?? null; at; at = at.parentElement) {
    const found = at.querySelector<T>(selector);
    if (found) return found;
  }
  return null;
}

/**
 * Puts the keyboard in the Note's input, where ⌘J asks with the words selected as context: at the
 * Note's foot, or at the column's foot while it is open (#3677); the one nearest `near` when given.
 */
export function focusNoteAsk(mindId: string, near: Element | null = null): void {
  const own = `[data-note-ask-input="${CSS.escape(mindId)}"]`;
  const field =
    nearestTo<HTMLTextAreaElement>(near, own) ??
    document.querySelector<HTMLTextAreaElement>(own) ??
    document.querySelector<HTMLTextAreaElement>("[data-note-ask-input]");
  field?.focus();
}

/**
 * Words given back to the Note's input, which takes them once (#3765). `after`: they go after what
 * is typed there, on a line of their own, rather than only into an empty input.
 */
export const useEditedRequests = create<{
  byMind: Readonly<Record<string, { words: string; after: boolean }>>;
}>(() => ({ byMind: {} }));

/** Puts a sent request's words back in the Note's input, to change and send as a new request. */
export function editRequest(mindId: string, words: string): void {
  useEditedRequests.setState((state) => ({
    byMind: { ...state.byMind, [mindId]: { words, after: false } },
  }));
}

/**
 * Keeps words the User wrote for a message that has gone, in the input after what it holds, and
 * after any kept before that the input hasn't taken yet.
 */
export function keepInInput(mindId: string, words: string): void {
  useEditedRequests.setState((state) => {
    const waiting = state.byMind[mindId];
    const kept = waiting?.after ? `${waiting.words}\n${words}` : words;
    return { byMind: { ...state.byMind, [mindId]: { words: kept, after: true } } };
  });
}

/** What the input holds once it takes words given back: `typed`, then those on a line of their own. */
export function withGivenBack(typed: string, given: { words: string; after: boolean }): string {
  if (typed.trim() === "") return given.words;
  return given.after ? `${typed.trimEnd()}\n${given.words}` : typed;
}

/** The label goes once the User starts the next request, or closes it. */
export const clearNoteAsk = (
  conversationId: string | null,
  mindId: string,
  pairingId?: string,
  options?: { force?: boolean },
): void => {
  const force = options?.force === true;
  const clearable = (ask: NoteAsk | undefined): boolean =>
    ask !== undefined &&
    !isGoing(ask) &&
    (force || (ask.state !== "failed" && (ask.mindId === "" || ask.mindId === mindId)));
  if (force) {
    missingProgram.dismissMissingProgramPill(mindId, backgroundAgentNow(mindId) !== null);
    void core.markNoteTurnsSeen({ mindId }).catch(useAppStore.getState().reportError);
  }
  if (conversationId !== null) {
    const ask = useNoteAsks.getState().byConversation[conversationId];
    if (clearable(ask)) putConversation(conversationId, null);
    return;
  }
  const keys = pairingId && pairingId !== mindId ? [pairingId, mindId] : [mindId];
  for (const key of keys) {
    const pending = useNoteAsks.getState().pendingByPairing[key];
    if (clearable(pending)) putPending(key, null);
  }
};

export { firstWordsOf, withoutCitations } from "./noteAskText";
export { caretOf, selectedForRequest };
