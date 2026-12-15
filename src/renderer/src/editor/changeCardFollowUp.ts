/**
 * Follow-up requests sent directly from a waiting Change Card to the Note's own-AI conversation
 * (#3655): tracks waiting its turn -> working on it -> revised change (or problem).
 */
import { useEffect } from "react";
import { create } from "zustand";
import { clipText } from "../../../shared/fixRequest";
import { MAX_NOTE_ASK_CHARS } from "../../../shared/noteAsk";
import { useNoteAgents } from "../askYourAi";
import { describeError, errorMessage } from "../errors";
import { askInNote, isGoing, useNoteAsks, useNoteColumns, useNoteTrails } from "../ownAiInNote";
import { useAppStore } from "../store";
import type { ChangeCardGroup, Translate } from "./changeCards";

export type CardFollowUpPhase = "sending" | "waiting" | "working" | "failed";

export interface CardFollowUpEntry {
  mindId: string;
  cardId: string;
  ids: readonly string[];
  request: string;
  conversationId: string | null;
  turnId: string | null;
  agent: string;
  words: string;
  phase: CardFollowUpPhase;
  problem: string | null;
}

const isBusyPhase = (phase: CardFollowUpPhase): boolean =>
  phase === "sending" || phase === "waiting" || phase === "working";

/** Proposal ids on `mindId` whose Change Card currently has a queued or working follow-up. */
export function busyFollowUpProposalIds(mindId: string): ReadonlySet<string> {
  const entries = useCardFollowUps.getState().byKey;
  const asks = useNoteAsks.getState();
  const trails = useNoteTrails.getState();
  const busy = new Set<string>();
  for (const entry of Object.values(entries)) {
    if (entry.mindId !== mindId) continue;
    const ask = entry.conversationId ? asks.byConversation[entry.conversationId] : undefined;
    const ended = entry.turnId ? asks.endedByTurn[entry.turnId] : undefined;
    const trail = entry.turnId ? trails.byTurn[entry.turnId] : undefined;
    const { view } = deriveCardFollowUpState(entry, ask, ended, trail);
    if (view && isBusyPhase(view.phase)) {
      for (const id of entry.ids) busy.add(id);
    }
  }
  return busy;
}

/** Excludes proposals whose card currently has an active follow-up revision in flight. */
export function filterNonBusyProposalIds(
  mindId: string,
  allPending: readonly { id: string }[],
  ids: readonly string[] | "all",
): readonly string[] | "all" {
  const busy = busyFollowUpProposalIds(mindId);
  if (busy.size === 0) return ids;
  const source = ids === "all" ? allPending.map((each) => each.id) : ids;
  return source.filter((id) => !busy.has(id));
}

const keyOf = (mindId: string, cardId: string) => `${mindId}:${cardId}`;

export const useCardFollowUps = create<{
  byKey: Readonly<Record<string, CardFollowUpEntry>>;
}>(() => ({ byKey: {} }));

function putEntry(entry: CardFollowUpEntry): void {
  const key = keyOf(entry.mindId, entry.cardId);
  useCardFollowUps.setState((state) => ({
    byKey: { ...state.byKey, [key]: entry },
  }));
}

export function clearCardFollowUp(mindId: string, cardId: string): void {
  const key = keyOf(mindId, cardId);
  if (!(key in useCardFollowUps.getState().byKey)) return;
  useCardFollowUps.setState((state) => {
    const { [key]: _gone, ...rest } = state.byKey;
    return { byKey: rest };
  });
}

/** Whether a waiting Change Card from `pairingId` can accept an inline follow-up to the Note's AI. */
export function useCanFollowUpCard(mindId: string, pairingId: string | null): boolean {
  const agents = useNoteAgents(mindId);
  if (!pairingId) return false;
  return agents.some((each) => each.id === pairingId);
}

export function deriveCardFollowUpState(
  entry: CardFollowUpEntry | null,
  ask: ReturnType<typeof useNoteAsks.getState>["byConversation"][string] | undefined,
  ended: ReturnType<typeof useNoteAsks.getState>["endedByTurn"][string] | undefined,
  trail: ReturnType<typeof useNoteTrails.getState>["byTurn"][string] | undefined,
): {
  view: { phase: CardFollowUpPhase; agent: string; problem: string | null } | null;
  clear: boolean;
} {
  if (!entry) return { view: null, clear: false };
  const settledOk = ended !== undefined && (ended.state === "landed" || ended.state === "stopped");
  const isQueued =
    entry.turnId !== null &&
    ask !== undefined &&
    ask.turnId !== entry.turnId &&
    (ask.held.includes(entry.turnId) || ask.queued.includes(entry.turnId));
  const isWorking =
    entry.turnId !== null &&
    ((ask?.turnId === entry.turnId && isGoing(ask)) || trail?.state === "working");
  const isFailed =
    ended?.state === "failed" || trail?.state === "failed" || entry.phase === "failed";
  // If a turn was dropped, discarded, or settled without an `endedByTurn` entry, never leave
  // Accept/Reject disabled forever.
  const dropped =
    entry.turnId !== null &&
    !settledOk &&
    !isFailed &&
    !isQueued &&
    !isWorking &&
    (ask === undefined || !isGoing(ask) || ask.turnId !== entry.turnId);

  if (settledOk || dropped) return { view: null, clear: true };
  if (isFailed)
    return { view: { phase: "failed", agent: entry.agent, problem: entry.problem }, clear: false };
  if (isQueued)
    return { view: { phase: "waiting", agent: entry.agent, problem: null }, clear: false };
  if (isWorking)
    return { view: { phase: "working", agent: entry.agent, problem: null }, clear: false };
  return { view: { phase: entry.phase, agent: entry.agent, problem: entry.problem }, clear: false };
}

/**
 * Live follow-up state for one Change Card, derived from the Note's conversation state
 * (`useNoteAsks` / `useNoteTrails`) so it transitions smoothly: waiting its turn -> working on it
 * -> cleared once the turn lands (and the card updates to the new change).
 */
export function useCardFollowUpState(
  mindId: string,
  cardId: string,
): { phase: CardFollowUpPhase; agent: string; problem: string | null } | null {
  const entry = useCardFollowUps((state) => state.byKey[keyOf(mindId, cardId)] ?? null);
  const ask = useNoteAsks((state) =>
    entry?.conversationId ? state.byConversation[entry.conversationId] : undefined,
  );
  const ended = useNoteAsks((state) =>
    entry?.turnId ? state.endedByTurn[entry.turnId] : undefined,
  );
  const trail = useNoteTrails((state) => (entry?.turnId ? state.byTurn[entry.turnId] : undefined));

  const { view, clear } = deriveCardFollowUpState(entry, ask, ended, trail);

  useEffect(() => {
    if (clear) clearCardFollowUp(mindId, cardId);
  }, [clear, mindId, cardId]);

  return view;
}

/** Sends a follow-up revision line from a Change Card through the Note conversation's `askInNote`. */
export async function sendCardFollowUp(params: {
  mindId: string;
  card: Pick<ChangeCardGroup, "id" | "ids" | "request">;
  summary: string;
  agent: string;
  pairingId: string;
  typed: string;
  tabId?: string;
  t: Translate;
}): Promise<boolean> {
  const { mindId, card, summary, agent, pairingId, typed, tabId, t } = params;
  const trimmed = typed.trim();
  if (trimmed === "") return false;
  if (trimmed.length > MAX_NOTE_ASK_CHARS) {
    putEntry({
      mindId,
      cardId: card.id,
      ids: [...card.ids],
      request: card.request,
      conversationId: null,
      turnId: null,
      agent,
      words: trimmed,
      phase: "failed",
      problem: t("error.noteAsk.tooLong", { max: MAX_NOTE_ASK_CHARS }),
    });
    return false;
  }

  const cols = useNoteColumns.getState();
  const asks = useNoteAsks.getState();
  const seeded = Boolean(cols.seeded[pairingId]);
  const activeConvId = cols.activeByPairing[pairingId] ?? null;
  const activeAsk = activeConvId !== null ? asks.byConversation[activeConvId] : undefined;
  const activeBelongsToOtherNote = activeAsk !== undefined && activeAsk.mindId !== mindId;
  const lastConvId = asks.lastByMind[mindId]?.conversationId ?? null;
  const lastAsk = lastConvId !== null ? asks.byConversation[lastConvId] : undefined;
  const lastMatchesPairing =
    lastConvId !== null && (lastAsk === undefined || lastAsk.pairingId === pairingId);

  // Never inherit another Note's conversation or running turn: queue only when the running turn
  // belongs to this card's own Note.
  const conversationId = activeBelongsToOtherNote
    ? lastMatchesPairing
      ? lastConvId
      : null
    : activeConvId;
  const sameNoteAsk =
    conversationId !== null
      ? asks.byConversation[conversationId]
      : ((asks.pendingByPairing[pairingId]?.mindId === mindId
          ? asks.pendingByPairing[pairingId]
          : undefined) ?? asks.pendingByPairing[mindId]);
  const goingOnThisNote =
    sameNoteAsk !== undefined && sameNoteAsk.mindId === mindId && isGoing(sameNoteAsk);

  const base: CardFollowUpEntry = {
    mindId,
    cardId: card.id,
    ids: [...card.ids],
    request: card.request,
    conversationId,
    turnId: null,
    agent,
    words: trimmed,
    phase: goingOnThisNote ? "waiting" : "sending",
    problem: null,
  };
  putEntry(base);

  const fullPrompt = t("proposal.followup.prompt", { change: summary, request: trimmed });
  let promptWords = fullPrompt;
  if (fullPrompt.length > MAX_NOTE_ASK_CHARS) {
    const overhead = t("proposal.followup.prompt", { change: "x", request: "x" }).length - 2;
    const summaryBudget = MAX_NOTE_ASK_CHARS - overhead - trimmed.length;
    promptWords =
      summaryBudget >= 20
        ? clipText(
            t("proposal.followup.prompt", {
              change: clipText(summary, summaryBudget),
              request: trimmed,
            }),
            MAX_NOTE_ASK_CHARS,
          )
        : trimmed;
  }
  const cardQuote = clipText(summary.trim() || trimmed, MAX_NOTE_ASK_CHARS);

  try {
    const outcome = await askInNote(
      mindId,
      {
        words: promptWords,
        quote: cardQuote,
        selection: null,
        caret: "",
        reviseProposal: { request: card.request, ids: [...card.ids] },
      },
      {
        ...(tabId !== undefined && { tabId }),
        ...((seeded || activeBelongsToOtherNote) && { conversationId }),
        pairingId,
        ...(goingOnThisNote && { intoRunning: true }),
        onTurn: (info) => {
          putEntry({
            ...base,
            conversationId: info.conversationId,
            turnId: info.turnId,
            phase: info.status === "queued" ? "waiting" : "working",
          });
        },
      },
    );
    if (outcome === "started" || outcome === "sent") return true;
    putEntry({
      ...base,
      phase: "failed",
      problem: t(outcome === "busy" ? "proposal.followup.busy" : "proposal.followup.failed", {
        agent,
      }),
    });
    return false;
  } catch (error) {
    const tooLong = describeError(error).wording?.key === "error.noteAsk.tooLong";
    if (!tooLong) useAppStore.getState().reportError(error);
    putEntry({
      ...base,
      phase: "failed",
      problem: tooLong ? errorMessage(error, t) : t("proposal.followup.failed", { agent }),
    });
    return false;
  }
}
