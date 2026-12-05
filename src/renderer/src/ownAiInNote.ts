/**
 * The input at a Note's foot, for a User whose own AI is a command-line one IncarnaMind runs in
 * the background (ADR-0034, #3627, #3731): what is asked, how each request goes as the core tells
 * it ("agents.noteTurn"), and the changes it makes in the Note it was asked from, drawn as written
 * as they come in every window (#3885, #3901) and applied in the window that asked once it ends,
 * with the applied-edit line and its Undo, as the assistant's are (`applyTurn`). Active-
 * conversation, History and persistence state live in `./noteConversations`.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type * as Y from "yjs";
import { create } from "zustand";
import type {
  AgentPairing,
  NoteAnswer,
  NoteChangeApplied,
  NoteCitation,
  NoteHeldEdit,
  NoteMode,
  NoteQuestion,
  NoteSelectionBlock,
  NoteStep,
  NoteTurn,
  NoteTurnEvent,
  NoteTurnLimit,
  NoteTurnProblem,
} from "../../core/api";
import { mindName } from "../../shared/naming";
import { NODE_CHARACTER, proposalRequestOf } from "../../shared/proposals";
import { dismissAgentNote } from "./agentNotes";
import { runnerName } from "./askedAgent";
import {
  agentsToAsk,
  askFirstAgent,
  ownAiRunsHereNow,
  useAgentsByMind,
  useAgentsToAsk,
  useOwnAiRunsHere,
} from "./askYourAi";
import type { ChangedMind } from "./changedMinds";
import { clientId } from "./clientId";
import { core } from "./core";
import { mindIdOf, onMindEditorOpen, openMindEditors } from "./editor/openEditors";
import { drawApplying } from "./editor/proposalReview";
import { currentTabOf } from "./layoutSlice";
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
  startNewConversation,
  useColumnOpen,
  useNoteColumns,
  useNoteConversations,
} from "./noteConversations";
import { useNotices } from "./notices";
import { hiddenForOwnAiNow, runsInBackground, useHiddenForOwnAi } from "./ownAiPanel";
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
  /** Follow-ups typed while a brand-new run is still in preflight, cleared once the core holds them. */
  pendingHeld?: readonly { id: string; words: string }[];
  /** Sent again once the User lets the agent propose changes. */
  asked: NoteAsked;
}

/** Terminal outcome of a turn, kept by turnId even when a follow-up takes the visible slot. */
export interface EndedNoteTurn {
  state: Exclude<NoteTurnEvent["state"], "working">;
  changed: number;
}

/** A submitted request that failed before the core recorded a turn, kept recoverable per conversation. */
export interface LocalUnsentTurn {
  id: string;
  mindId: string;
  mindTitle: string;
  pairingId: string;
  request: string;
  quote: string;
  at: string;
}

export const useNoteAsks = create<{
  byConversation: Readonly<Record<string, NoteAsk>>;
  /**
   * Brief preflight placeholder while a brand-new conversation waits for its id, keyed by
   * pairingId (or mindId when no pairing is cached yet) so switching Notes mid-preflight still
   * sees the pending start (#3731).
   */
  pendingByPairing: Readonly<Record<string, NoteAsk>>;
  /** Latest turn started per mindId, for callers such as Write notes. */
  lastByMind: Readonly<Record<string, { conversationId: string; turnId: string }>>;
  /** Terminal results keyed by turnId so callers waiting on a turn still settle after follow-ups. */
  endedByTurn: Readonly<Record<string, EndedNoteTurn>>;
  /** Failed turn details (limit kind, reset time, actions) kept by turnId independently of the draft. */
  failedByTurn: Readonly<Record<string, NoteAsk>>;
  /** Settled notices per originating Note across pairings, kept until opened or dismissed. */
  otherNoteNotices: Readonly<Record<string, NoteAsk>>;
  /** Submitted requests that failed before reaching the core, keyed by conversationId or pairingId. */
  localUnsentByKey: Readonly<Record<string, readonly LocalUnsentTurn[]>>;
  /** Unmodified draft auto-restored from a failed limit turn, replaceable by explicit Edit actions. */
  restoredDraftByMind: Readonly<Record<string, { turnId: string; words: string }>>;
}>(() => ({
  byConversation: {},
  pendingByPairing: {},
  lastByMind: {},
  endedByTurn: {},
  failedByTurn: {},
  otherNoteNotices: {},
  localUnsentByKey: {},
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
  doing: NoteTurnEvent["doing"];
  steps: NoteStep[];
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
}

export const useNoteTrails = create<{ byTurn: Readonly<Record<string, NoteTrail>> }>(() => ({
  byTurn: {},
}));

const sum = (applied: readonly NoteChangeApplied[], field: "changed" | "added" | "tables") =>
  applied.reduce((total, each) => total + each[field], 0);

const changedInNote = (event: Pick<NoteTurnEvent, "mindId" | "applied">) => {
  const here = event.applied.filter((each) => each.mindId === event.mindId);
  return sum(here, "changed") + sum(here, "added");
};

function keepTrail(event: NoteTurnEvent): void {
  const changed = changedInNote(event);
  useNoteTrails.setState((state) => {
    const was = state.byTurn[event.turnId];
    const ended = event.state !== "working";
    const now = Date.now();
    const asking = !ended && event.questions.length > 0;
    const since = was?.askingSince ?? null;
    return {
      byTurn: {
        ...state.byTurn,
        [event.turnId]: {
          conversationId: event.conversationId,
          mindId: event.mindId,
          state: event.state,
          doing: ended ? (was?.doing ?? null) : event.doing,
          steps: event.steps.length > 0 || !was ? event.steps : was.steps,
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
          changed: Math.max(changed, was?.changed ?? 0),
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
  for (const pending of ask.pendingHeld ?? []) {
    if (seen.has(pending.id)) continue;
    seen.add(pending.id);
    items.push(pending);
  }
  return items;
}

/** By turn: the changes of a turn asked here that ended, being applied in this window. */
const applying = new Map<string, Promise<void>>();

/**
 * Whether a change just come into `mindId` is one a running request is making there as asked: it
 * is drawn as written from its first frame, in every window, never as waiting for the User, and
 * applies with the rest of the request once it ends (#3885, #3901).
 */
export function writingAsAsked(doc: Y.Doc, mindId: string, request: string): boolean {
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
    const writing = event.applied.filter((each) => !each.own);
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

/**
 * Once a turn asked here ended, its changes applied in this window: until then the core holds
 * them as waiting, so what reads the Note after the turn, such as its Check, waits for this.
 */
export const turnApplied = (turnId: string): Promise<void> =>
  applying.get(turnId) ?? Promise.resolve();

/** The background-runnable connected AI that can read `mindId`, or null. */
export function useBackgroundAgent(mindId: string): AgentPairing | null {
  const hidden = useHiddenForOwnAi();
  const agents = useAgentsToAsk(mindId);
  const runsHere = useOwnAiRunsHere();
  if (!hidden) return null;
  return agents.find((each) => runsInBackground(each, runsHere)) ?? null;
}

export function backgroundAgentNow(mindId: string): AgentPairing | null {
  if (!hiddenForOwnAiNow()) return null;
  const runsHere = ownAiRunsHereNow();
  return agentsToAsk(mindId).find((each) => runsInBackground(each, runsHere)) ?? null;
}

/** What a Note's conversation calls the agent that runs it: Codex on a connection still named as listed. */
const nameIn = (pairing: AgentPairing) => runnerName({ agent: pairing, background: true });

/** The name of the agent the Note's input runs on, or "" when none can run here. */
export function useNoteAgentName(mindId: string): string {
  const agents = useAgentsToAsk(mindId);
  const runsHere = useOwnAiRunsHere();
  const agent = agents.find((each) => runsInBackground(each, runsHere));
  return agent ? nameIn(agent) : "";
}

/** Whether the Note shows its input: only the User's own AI asks, and one of its agents can run so. */
export function useNoteAskShown(mindId: string): boolean {
  return useBackgroundAgent(mindId) !== null;
}

export const noteAskShownNow = (mindId: string): boolean => backgroundAgentNow(mindId) !== null;

/** Active conversation id and live ask state for `mindId`'s background agent. */
export function useActiveConversation(mindId: string): {
  pairing: AgentPairing | null;
  conversationId: string | null;
  seeded: boolean;
  ask: NoteAsk | undefined;
} {
  const pairing = useBackgroundAgent(mindId);
  const pairingId = pairing?.id ?? "";
  const conversationId = useNoteColumns((state) =>
    pairingId ? (state.activeByPairing[pairingId] ?? null) : null,
  );
  const seeded = useNoteColumns((state) => (pairingId ? Boolean(state.seeded[pairingId]) : false));
  const ask = useNoteAsks((state) =>
    conversationId !== null
      ? state.byConversation[conversationId]
      : ((pairingId ? state.pendingByPairing[pairingId] : undefined) ??
        state.pendingByPairing[mindId]),
  );
  return { pairing, conversationId, seeded, ask };
}

const EMPTY_NOTE_IDS: ReadonlySet<string> = new Set();

export function useOtherNoteNotices(currentMindId: string): NoteAsk[] {
  const notices = useNoteAsks((state) => state.otherNoteNotices);
  return Object.values(notices).filter(
    (each) => each.mindId !== "" && each.mindId !== currentMindId,
  );
}

export function dismissOtherNoteNotice(mindId: string, clearSidebar = true): void {
  const notice = useNoteAsks.getState().otherNoteNotices[mindId];
  if (!notice) return;
  useNoteAsks.setState((state) => {
    const { [mindId]: _gone, ...rest } = state.otherNoteNotices;
    return { otherNoteNotices: rest };
  });
  if (clearSidebar) {
    for (const made of notice.made) dismissAgentNote(made.mindId);
    for (const wait of notice.waiting) dismissAgentNote(wait.mindId);
    if (notice.changed > 0) dismissAgentNote(notice.mindId);
  }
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

let localUnsentSeq = 0;

function titleForMind(mindId: string): string {
  const live = useAppStore.getState().minds.find((each) => each.id === mindId);
  return (live && mindName(live)) || "";
}

export function recordLocalUnsent(
  key: string,
  item: { mindId: string; pairingId: string; request: string; quote: string },
): string {
  const id = `local-unsent-${++localUnsentSeq}`;
  const entry: LocalUnsentTurn = {
    id,
    mindId: item.mindId,
    mindTitle: titleForMind(item.mindId),
    pairingId: item.pairingId,
    request: item.request,
    quote: item.quote,
    at: new Date().toISOString(),
  };
  useNoteAsks.setState((state) => ({
    localUnsentByKey: {
      ...state.localUnsentByKey,
      [key]: [...(state.localUnsentByKey[key] ?? []), entry],
    },
  }));
  return id;
}

export function discardLocalUnsent(id: string): void {
  useNoteAsks.setState((state) => {
    let changed = false;
    const next: Record<string, readonly LocalUnsentTurn[]> = {};
    for (const [key, list] of Object.entries(state.localUnsentByKey)) {
      const filtered = list.filter((each) => each.id !== id);
      if (filtered.length !== list.length) changed = true;
      if (filtered.length > 0) next[key] = filtered;
    }
    return changed ? { localUnsentByKey: next } : state;
  });
}

export function useLocalUnsent(
  conversationId: string | null,
  pairingId: string,
  mindId: string,
): LocalUnsentTurn[] {
  const byKey = useNoteAsks((state) => state.localUnsentByKey);
  const keys = [
    ...(conversationId ? [conversationId] : []),
    ...(pairingId ? [pairingId] : []),
    ...(mindId ? [mindId] : []),
  ];
  const seen = new Set<string>();
  const result: LocalUnsentTurn[] = [];
  for (const key of keys) {
    for (const item of byKey[key] ?? []) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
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
  const otherNotices = useNoteAsks((state) => state.otherNoteNotices);
  if (!hidden || !layout) return EMPTY_NOTE_IDS;
  let shown: Set<string> | null = null;
  let hasOpenComposer = false;
  const collectAsk = (ask: NoteAsk | undefined) => {
    if (!ask || (ask.state !== "landed" && ask.state !== "stopped")) return;
    shown ??= new Set();
    for (const made of ask.made) shown.add(made.mindId);
    for (const wait of ask.waiting) shown.add(wait.mindId);
    if (ask.changed > 0 && ask.mindId) shown.add(ask.mindId);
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
    if (conversationId) collectAsk(byConversation[conversationId]);
  }
  if (hasOpenComposer) {
    for (const notice of Object.values(otherNotices)) collectAsk(notice);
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
  const pairing = agentsToAsk(mindId).find((each) => each.id === pairingId);
  if (pairing) return nameIn(pairing);
  return (
    useNoteConversations.getState().list.find((each) => each.pairingId === pairingId)?.agent ??
    "Claude Code"
  );
};

/** One Note's changes of a turn, as the applied-edit line counts them. */
const rowOf = (mindId: string, applied: readonly NoteChangeApplied[]): ChangedMind => ({
  mindId,
  created: false,
  filled: false,
  requests: applied.map((each) => each.request),
  wrote: sum(applied, "added"),
  changed: sum(applied, "changed"),
  tables: sum(applied, "tables"),
  charts: 0,
  chartNotDrawn: null,
  unlinkedSources: 0,
  droppedSources: 0,
  extraCells: 0,
});

function heard(event: NoteTurnEvent): void {
  keepTrail(event);
  drawHeard(event);
  const changedHere = changedInNote(event);
  if (event.state !== "working") {
    const endedState = event.state;
    useNoteAsks.setState((state) => ({
      endedByTurn: {
        ...state.endedByTurn,
        [event.turnId]: { state: endedState, changed: changedHere },
      },
    }));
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
    // Not the line's, an ended request asked here still has its changes applied.
    if (event.state !== "working") applyEnded(event);
    return;
  }
  // A turn that ended stays ended: nothing of it said later takes it back to working.
  if (was?.turnId === event.turnId && was.state !== "working" && event.state === "working") return;
  // Stopped, the request leaves no reply (#3677); what it wrote here before Stop stays, with its
  // line and Undo, as at an end (ADR-0034).
  if (event.state === "stopped" && changedHere === 0) {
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
    versions: null,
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
    ...(was?.pendingHeld && was.pendingHeld.length > 0 && { pendingHeld: was.pendingHeld }),
    asked: keptAsked,
  };
  putConversation(event.conversationId, nextAsk);
  if (event.state === "working") {
    useNoteAsks.setState((state) => {
      if (!(event.mindId in state.otherNoteNotices)) return state;
      const { [event.mindId]: _gone, ...rest } = state.otherNoteNotices;
      return { otherNoteNotices: rest };
    });
  } else {
    useNoteAsks.setState((state) => ({
      ...(event.state === "failed"
        ? { failedByTurn: { ...state.failedByTurn, [event.turnId]: nextAsk } }
        : {}),
      ...(event.mindId
        ? { otherNoteNotices: { ...state.otherNoteNotices, [event.mindId]: nextAsk } }
        : {}),
    }));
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
}

/** An ended request asked in this window: its changes in the Notes, applied here once. */
function applyEnded(event: NoteTurnEvent): void {
  if (!askedHere.delete(event.turnId)) return;
  const askedTabId = askedTab.get(event.turnId);
  askedTab.delete(event.turnId);
  sentHere.delete(event.turnId);
  // Claude Code no longer had the Note's conversation, so this request began a new one.
  if (event.fresh) useNotices.getState().confirm("noteAsk.fresh");
  const byNote = new Map<string, NoteChangeApplied[]>();
  // A change in a Note the agent wrote applied already, with its own Undo there.
  for (const each of event.applied.filter((change) => !change.own))
    byNote.set(each.mindId, [...(byNote.get(each.mindId) ?? []), each]);
  const askedFrom = currentTabOf(useAppStore.getState().layout)?.item ?? null;
  const { turnId } = event;
  // Loaded when a turn ends: the selection menu's edits load this module, and the assistant's
  // applied edits load the menu's.
  const applied = import("./askedChanges")
    .then(async ({ applyTurn }) => {
      // One Note that fails never lets what reads the Notes after the turn start on the rest early.
      const settled = await Promise.allSettled(
        [...byNote].map(([mindId, changes]) => {
          const row = rowOf(mindId, changes);
          return applyTurn(turnId, row, () => row, {
            made: false,
            created: false,
            askedFrom,
            ...(askedTabId && { askedTabId }),
          });
        }),
      );
      for (const each of settled) {
        if (each.status === "rejected") useAppStore.getState().reportError(each.reason);
      }
    })
    .catch(useAppStore.getState().reportError)
    .finally(() => applying.delete(turnId));
  applying.set(turnId, applied);
}

let listening = false;
export function listen(): void {
  if (listening) return;
  listening = true;
  core.on("agents.noteTurn", heard);
  core.on("agents.noteConversationsChanged", (changed) => {
    void refreshNoteConversations().catch(useAppStore.getState().reportError);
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
  mode?: NoteMode;
  /** True when the User explicitly typed into a running conversation from another Note (#3731). */
  intoRunning?: boolean;
  /** Send into the running request at once instead of holding until its reply ends (#3765). */
  now?: boolean;
}

/**
 * In-flight first request on a blank conversation, keyed by pairingId (or mindId when uncached),
 * so switching Notes mid-preflight sees the pending start and waits for its conversation id.
 */
const startingByPairing = new Map<string, Promise<"started" | "failed">>();
let pendingHeldSeq = 0;

function dropPendingHeld(pendingId: string): void {
  useNoteAsks.setState((state) => {
    let changed = false;
    const nextByConversation = { ...state.byConversation };
    for (const [id, ask] of Object.entries(state.byConversation)) {
      if (!ask.pendingHeld?.some((each) => each.id === pendingId)) continue;
      const filtered = ask.pendingHeld.filter((each) => each.id !== pendingId);
      const { pendingHeld: _old, ...rest } = ask;
      nextByConversation[id] = filtered.length > 0 ? { ...rest, pendingHeld: filtered } : rest;
      changed = true;
    }
    const nextPending = { ...state.pendingByPairing };
    for (const [id, ask] of Object.entries(state.pendingByPairing)) {
      if (!ask.pendingHeld?.some((each) => each.id === pendingId)) continue;
      const filtered = ask.pendingHeld.filter((each) => each.id !== pendingId);
      const { pendingHeld: _old, ...rest } = ask;
      nextPending[id] = filtered.length > 0 ? { ...rest, pendingHeld: filtered } : rest;
      changed = true;
    }
    return changed ? { byConversation: nextByConversation, pendingByPairing: nextPending } : state;
  });
}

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
  const agent = backgroundAgentNow(mindId);
  const pendingKey = opts.pairingId ?? agent?.id ?? mindId;
  const inflight = startingByPairing.get(pendingKey);
  let pendingHeldId: string | null = null;
  if (inflight) {
    const waitingAsk = useNoteAsks.getState().pendingByPairing[pendingKey];
    if (waitingAsk) {
      pendingHeldId = `pending-held-${++pendingHeldSeq}`;
      putPending(pendingKey, {
        ...waitingAsk,
        pendingHeld: [...(waitingAsk.pendingHeld ?? []), { id: pendingHeldId, words: asked.words }],
      });
    }
    const firstOutcome = await inflight;
    if (firstOutcome === "failed") {
      if (pendingHeldId) dropPendingHeld(pendingHeldId);
      recordLocalUnsent(pendingKey, {
        mindId,
        pairingId: opts.pairingId ?? agent?.id ?? "",
        request: asked.words,
        quote: asked.quote,
      });
      return "kept-unsent";
    }
  }
  const cols = useNoteColumns.getState();
  const pairingId = opts.pairingId ?? agent?.id;
  const liveActive =
    pairingId && cols.seeded[pairingId] ? (cols.activeByPairing[pairingId] ?? null) : undefined;
  const targetConversationId =
    opts.conversationId !== undefined
      ? (opts.conversationId ??
        (inflight && opts.intoRunning && typeof liveActive === "string" ? liveActive : null))
      : liveActive;
  const modelKey = typeof targetConversationId === "string" ? targetConversationId : "";
  const model = cols.model[modelKey];
  // A new request brings the newest back into view in the column.
  useNoteColumns.setState({ at: null });

  // Sent, the request shows at once, as a chat shows a message sent: the core's answer settles it
  // once its AI is under way, or puts back the line before it.
  const before =
    typeof targetConversationId === "string"
      ? useNoteAsks.getState().byConversation[targetConversationId]
      : useNoteAsks.getState().pendingByPairing[pendingKey];
  const sending = isGoing(before)
    ? null
    : sendingAsk(
        mindId,
        typeof targetConversationId === "string" ? targetConversationId : null,
        asked,
      );
  if (sending) {
    if (typeof targetConversationId === "string") putConversation(targetConversationId, sending);
    else putPending(pendingKey, sending);
  }
  const unsent = () => {
    if (!sending) return;
    if (typeof targetConversationId === "string") {
      if (useNoteAsks.getState().byConversation[targetConversationId] === sending) {
        putConversation(targetConversationId, before ?? null);
      }
    } else {
      const curPending = useNoteAsks.getState().pendingByPairing[pendingKey];
      if (
        curPending === sending ||
        (curPending?.turnId === null && curPending.startedAt === sending.startedAt)
      ) {
        putPending(pendingKey, before ?? null);
      }
    }
  };
  let start: Awaited<ReturnType<typeof core.askInNote>>;
  const startingFirst = sending !== null && typeof targetConversationId !== "string";
  const pendingStart = startingFirst ? Promise.withResolvers<"started" | "failed">() : null;
  if (pendingStart) startingByPairing.set(pendingKey, pendingStart.promise);
  try {
    start = await core.askInNote({
      mindId,
      words: asked.words,
      clientId,
      ...(opts.pairingId !== undefined && { pairingId: opts.pairingId }),
      ...(targetConversationId !== undefined && { conversationId: targetConversationId }),
      ...(opts.intoRunning === true && { intoRunning: true }),
      ...(opts.mode !== undefined && { mode: opts.mode }),
      ...(model && { model }),
      ...(asked.quote !== "" && { quote: asked.quote }),
      ...(asked.selection && { selection: asked.selection }),
      ...(asked.caret && !asked.selection && { caret: asked.caret }),
      ...(asked.fixAsk === true && { fixAsk: true }),
    });
  } catch (error) {
    unsent();
    if (pendingHeldId) dropPendingHeld(pendingHeldId);
    if (pendingStart) {
      startingByPairing.delete(pendingKey);
      pendingStart.resolve("failed");
    }
    throw error;
  }
  if (start.kind === "link" || start.kind === "busy" || start.kind === "sent") unsent();
  if (start.kind === "link" || start.kind === "busy") {
    if (pendingHeldId) dropPendingHeld(pendingHeldId);
    if (pendingStart) {
      startingByPairing.delete(pendingKey);
      pendingStart.resolve("failed");
    }
    if (start.kind === "busy") {
      useNotices
        .getState()
        .confirm("noteAsk.busy", { agent: nameIn(start.pairing) }, { look: true });
    }
    return start.kind;
  }
  if (start.kind === "sent") {
    if (pendingStart) {
      startingByPairing.delete(pendingKey);
      pendingStart.resolve("started");
    }
    if (useNoteColumns.getState().activeByPairing[start.pairing.id] !== start.conversationId) {
      selectConversation(start.pairing.id, start.conversationId);
    }
    askedHere.add(start.turnId);
    if (tabId) askedTab.set(start.turnId, tabId);
    sentHere.set(start.turnId, asked);
    // Shown at once, whether or not the core's word of it came first.
    const running = useNoteAsks.getState().byConversation[start.conversationId];
    if (running && running.turnId !== start.turnId && !running.held.includes(start.turnId)) {
      putConversation(start.conversationId, {
        ...running,
        held: [...running.held, start.turnId],
      });
    }
    if (pendingHeldId) dropPendingHeld(pendingHeldId);
    if (opts.now) await sendNowInNote(start.conversationId, start.turnId);
    return "sent";
  }
  if (pendingHeldId) dropPendingHeld(pendingHeldId);
  const carriedPendingHeld =
    typeof targetConversationId === "string"
      ? useNoteAsks.getState().byConversation[targetConversationId]?.pendingHeld
      : useNoteAsks.getState().pendingByPairing[pendingKey]?.pendingHeld;
  const conversationId =
    start.kind === "started"
      ? start.conversationId
      : typeof targetConversationId === "string"
        ? targetConversationId
        : null;
  const base: NoteAsk = {
    conversationId,
    mindId,
    turnId: start.kind === "started" ? start.turnId : null,
    pairingId: start.pairing.id,
    agent: nameIn(start.pairing),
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
    ...(start.kind === "started" &&
      carriedPendingHeld &&
      carriedPendingHeld.length > 0 && { pendingHeld: carriedPendingHeld }),
    asked,
  };
  // An event can arrive before the reply to the request: it wins.
  if (conversationId !== null) {
    const current = useNoteAsks.getState().byConversation[conversationId];
    if (current?.turnId !== base.turnId || base.turnId === null) {
      putConversation(conversationId, base);
    } else {
      putConversation(conversationId, {
        ...current,
        ...(start.kind === "started" &&
          carriedPendingHeld &&
          carriedPendingHeld.length > 0 && { pendingHeld: carriedPendingHeld }),
        asked,
      });
    }
  } else {
    putPending(pendingKey, base);
  }
  if (start.kind === "problem") {
    const hasQueuedOrTyped =
      (carriedPendingHeld && carriedPendingHeld.length > 0) ||
      (useNoteColumns.getState().draftByMind[mindId] ?? "").trim() !== "";
    if (hasQueuedOrTyped) {
      recordLocalUnsent(conversationId ?? pendingKey, {
        mindId,
        pairingId: start.pairing.id,
        request: asked.words,
        quote: asked.quote,
      });
    }
    if (pendingStart) {
      startingByPairing.delete(pendingKey);
      pendingStart.resolve("failed");
    }
    return hasQueuedOrTyped ? "kept-unsent" : "problem";
  }
  if (start.kind === "started") {
    clearRestoredDraft(mindId);
    dismissOtherNoteNotice(mindId, false);
    // Carry any model picked on a blank conversation onto the newly created conversation id.
    if (targetConversationId === null && model) {
      useNoteColumns.setState((state) => {
        const { "": _blank, ...rest } = state.model;
        return { model: { ...rest, [start.conversationId]: model } };
      });
    }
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
    askedHere.add(start.turnId);
    sentHere.set(start.turnId, asked);
    // Its first change may come before the core's first word of it: drawn as written all the same.
    if (!writingNow.has(start.turnId) && !useNoteAsks.getState().endedByTurn[start.turnId]) {
      writingNow.set(start.turnId, {
        mindId,
        pairingId: start.pairing.id,
        writing: [],
      });
    }
    if (tabId) askedTab.set(start.turnId, tabId);
    useNoteAsks.setState((state) => ({
      lastByMind: {
        ...state.lastByMind,
        [mindId]: { conversationId: start.conversationId, turnId: start.turnId },
      },
    }));
  }
  if (pendingStart) {
    startingByPairing.delete(pendingKey);
    pendingStart.resolve("started");
  }
  return start.kind;
}

/** A request as it is sent, before the core answers: working, on the agent the Note's input runs. */
function sendingAsk(
  mindId: string,
  conversationId: string | null,
  asked: NoteAsked,
): NoteAsk | null {
  const agent = backgroundAgentNow(mindId);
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

export const stopInNote = (conversationIdOrMindId: string): Promise<void> =>
  core.stopInNote(conversationIdOrMindId);

/** The held messages whose editor is open in this window, which ⌘↵ in the input leaves alone. */
const editingHere = new Set<string>();

const readAgain = () => useNoteColumns.setState((state) => ({ changed: state.changed + 1 }));

/**
 * Removes a request of the conversation that was never sent, or a message held for it, and reads
 * the conversation again.
 */
export async function discardInNote(conversationId: string, turnId: string): Promise<void> {
  editingHere.delete(turnId);
  await core.discardInNote(conversationId, turnId);
  sentHere.delete(turnId);
  askedTab.delete(turnId);
  askedHere.delete(turnId);
  readAgain();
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
    await discardInNote(conversationId, turn.id);
    useUndo.getState().push({
      said: (t) => t("noteColumn.discarded"),
      name: (t) => t("undo.name.discardMessage"),
      undo: async () => {
        const result = await core.restoreDiscardedInNote(conversationId, turn.id, turn.request);
        if (result === "already-restored") {
          readAgain();
          throw new UndoRefused((t) => t("noteColumn.discarded.alreadyBack"), null);
        }
        if (result === "gone") throw new UndoRefused((t) => t("noteColumn.discarded.gone"), null);
        if (activePairing && useNoteColumns.getState().activeByPairing[activePairing] === null) {
          selectConversation(activePairing, conversationId);
        }
        readAgain();
      },
      redo: async () => {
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
      sentHere.set(turnId, { words: edit.words, quote: "", selection: null });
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

/**
 * Sends a request that was never sent as a new one, by the link where no agent runs it here;
 * once it goes, the one not sent goes.
 */
export async function sendUnsent(
  conversationId: string,
  mindId: string,
  turn: { id: string; request: string },
) {
  if (resending.has(turn.id)) return;
  resending.add(turn.id);
  try {
    const asked = { words: turn.request, quote: "", selection: null };
    if (await askAgainInNote(mindId, asked, conversationId)) {
      await discardInNote(conversationId, turn.id);
    }
  } finally {
    resending.delete(turn.id);
  }
}

export async function sendLocalUnsent(id: string, conversationId: string | null): Promise<void> {
  if (resending.has(id)) return;
  const item = Object.values(useNoteAsks.getState().localUnsentByKey)
    .flat()
    .find((each) => each.id === id);
  if (!item) return;
  resending.add(id);
  try {
    const asked = { words: item.request, quote: item.quote, selection: null };
    if (await askAgainInNote(item.mindId, asked, conversationId)) {
      discardLocalUnsent(id);
    }
  } finally {
    resending.delete(id);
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

/**
 * Lets the agent propose changes, the switch Settings shows, and sends the request again: as this
 * window sent it, else from `turn`, the record of it a window that didn't send it has.
 */
export async function allowAndAskAgain(
  mindId: string,
  conversationId: string | null,
  turn?: { request: string; quote: string },
): Promise<void> {
  const state = useNoteAsks.getState();
  const agent = backgroundAgentNow(mindId);
  const ask =
    conversationId !== null
      ? state.byConversation[conversationId]
      : ((agent ? state.pendingByPairing[agent.id] : undefined) ?? state.pendingByPairing[mindId]);
  if (!ask) return;
  const asked = askedAgain(ask, turn);
  await core.updateAgent(ask.pairingId, { propose: true });
  if (asked) await askAgainInNote(ask.mindId || mindId, asked, conversationId);
  else clearNoteAsk(conversationId, mindId, ask.pairingId);
}

/**
 * What sending the last request again sends: as this window asked it, or from its turn's record.
 * The record keeps the words a request was about, not where they are: sent again without them,
 * its changes would no longer be held to them, so such a request is left for the User to ask
 * (null).
 */
export const askedAgain = (
  ask: NoteAsk,
  turn?: { request: string; quote: string },
): NoteAsked | null =>
  ask.asked.words !== ""
    ? ask.asked
    : turn && turn.request !== "" && turn.quote === ""
      ? { words: turn.request, quote: "", selection: null }
      : null;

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
): Promise<"started" | "problem" | "link" | "none" | "busy"> {
  const asks = useNoteAsks.getState();
  const agent = backgroundAgentNow(mindId);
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
  // The core sends no request about words selected into a run: a run another window began
  // meanwhile makes it "busy", never "sent".
  const went = await askInNote(
    mindId,
    {
      words,
      quote: selected.quote,
      selection: selected.selection,
    },
    {
      ...(agent && cols.seeded[agent.id] && { conversationId: activeId }),
      ...(agent && { pairingId: agent.id }),
    },
  );
  return went === "sent" ? "busy" : went === "kept-unsent" ? "problem" : went;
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
  if (force) dismissOtherNoteNotice(mindId, false);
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

/** The opening words of the paragraph the cursor is in, with nothing selected: where to write. */
export function caretOf(state: EditorState): string {
  const { empty, $from } = state.selection;
  if (!empty || $from.depth === 0) return "";
  return state.doc
    .child($from.index(0))
    .textBetween(0, state.doc.child($from.index(0)).content.size, " ", "")
    .trim()
    .slice(0, CARET_WORDS);
}

const CARET_WORDS = 80;

/**
 * An inline node in the text around a selection, as the core reads it there
 * (src/core/agents/access.ts): a line break as a space, anything else (a Citation, a footnote) as
 * one mark, so a change that drops it is a change outside the selection.
 */
const leafOf = (node: ProseMirrorNode) => (node.type.name === "hardBreak" ? " " : NODE_CHARACTER);

/**
 * The words selected in the Note, as a request's context: their text, and for each top-level
 * Block they are in its plain text before and after them, which a change inside leaves alone.
 * Null when nothing is selected.
 */
export function selectedForRequest(
  state: EditorState,
): { quote: string; selection: NoteSelectionBlock[] } | null {
  const { from, to, empty } = state.selection;
  if (empty) return null;
  const selection: NoteSelectionBlock[] = [];
  state.doc.forEach((node, offset) => {
    const start = offset + 1;
    const end = offset + node.nodeSize - 1;
    if (end <= from || start >= to) return;
    const blockId = node.attrs.id;
    if (typeof blockId !== "string" || blockId === "") return;
    selection.push({
      blockId,
      before: state.doc.textBetween(start, Math.max(start, from), " ", leafOf),
      after: state.doc.textBetween(Math.min(end, to), end, " ", leafOf),
    });
  });
  const quote = state.doc.textBetween(from, to, " ", "").trim();
  return quote !== "" && selection.length > 0 ? { quote: quote.slice(0, 4000), selection } : null;
}

/**
 * A reply's Citation tokens, which the AI writes as it does in a Note; a Note shows them as chips,
 * and a reply leaves them out until it shows them as chips too.
 */
export const withoutCitations = (reply: string) =>
  reply.replace(
    /\s?(?:\[cite:(?:[^\]\n[]|\[[^\]\n]*\])*(?:\]|$)|\[:\d+(?:$|(?:\.\d*|[a-zA-Z])[^\]\n[]*(?:\]|$)))/g,
    "",
  );

/** The first words of a reply, as one line: its Markdown marks gone. */
export const firstWordsOf = (reply: string): string =>
  (
    withoutCitations(reply)
      .split(/\n/)
      .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "").trim())
      .find((line) => line !== "") ?? ""
  )
    .replace(/\*\*|__|`/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
