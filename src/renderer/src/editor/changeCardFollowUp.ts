/**
 * Follow-up requests sent directly from a waiting Change Card to the Note's own-AI conversation
 * (#3655): tracks waiting its turn -> working on it -> revised change (or problem).
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useNoteAgents } from "../askYourAi";
import { askInNote, isGoing, useNoteAsks, useNoteColumns, useNoteTrails } from "../ownAiInNote";
import { useAppStore } from "../store";
import type { ChangeCardGroup, Translate } from "./changeCards";

export type CardFollowUpPhase = "sending" | "waiting" | "working" | "failed";

export interface CardFollowUpEntry {
  mindId: string;
  cardId: string;
  request: string;
  conversationId: string | null;
  turnId: string | null;
  agent: string;
  words: string;
  phase: CardFollowUpPhase;
  problem: string | null;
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

  const settledOk = ended !== undefined && (ended.state === "landed" || ended.state === "stopped");

  useEffect(() => {
    if (entry && settledOk) clearCardFollowUp(mindId, cardId);
  }, [entry, settledOk, mindId, cardId]);

  if (!entry || settledOk) return null;

  if (ended?.state === "failed" || trail?.state === "failed") {
    return { phase: "failed", agent: entry.agent, problem: entry.problem };
  }

  if (entry.turnId) {
    const queued =
      ask !== undefined &&
      ask.turnId !== entry.turnId &&
      (ask.held.includes(entry.turnId) || ask.queued.includes(entry.turnId));
    if (queued) return { phase: "waiting", agent: entry.agent, problem: null };
    const working =
      (ask?.turnId === entry.turnId && ask.state === "working") || trail?.state === "working";
    if (working) return { phase: "working", agent: entry.agent, problem: null };
  }

  return { phase: entry.phase, agent: entry.agent, problem: entry.problem };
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

  const cols = useNoteColumns.getState();
  const seeded = Boolean(cols.seeded[pairingId]);
  const conversationId = cols.activeByPairing[pairingId] ?? null;
  const currentAsk =
    conversationId !== null
      ? useNoteAsks.getState().byConversation[conversationId]
      : (useNoteAsks.getState().pendingByPairing[pairingId] ??
        useNoteAsks.getState().pendingByPairing[mindId]);
  const going = isGoing(currentAsk);

  const base: CardFollowUpEntry = {
    mindId,
    cardId: card.id,
    request: card.request,
    conversationId,
    turnId: null,
    agent,
    words: trimmed,
    phase: going ? "waiting" : "sending",
    problem: null,
  };
  putEntry(base);

  const promptWords = t("proposal.followup.prompt", { change: summary, request: trimmed });

  try {
    const outcome = await askInNote(
      mindId,
      {
        words: promptWords,
        quote: "",
        selection: null,
        caret: "",
        reviseProposal: { request: card.request, ids: [...card.ids] },
      },
      {
        ...(tabId !== undefined && { tabId }),
        ...(seeded && { conversationId }),
        pairingId,
        ...(going && { intoRunning: true }),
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
    useAppStore.getState().reportError(error);
    putEntry({
      ...base,
      phase: "failed",
      problem: t("proposal.followup.failed", { agent }),
    });
    return false;
  }
}
