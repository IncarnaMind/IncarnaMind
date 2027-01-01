/**
 * Missing-program refusal state and pairing selection helpers for the Note's ask box (#4442):
 * refreshing the Note's program list after a `missing` refusal updates what the box names for the
 * next request, while keeping the failed pill, typed words, and "Not sent" conversation row where
 * the failure happened, whether one or two programs are connected.
 */
import { create } from "zustand";
import type { AgentPairing } from "../../core/api";
import { logCaught } from "./errorLog";
import { useNotices } from "./notices";
import type { NoteAsk } from "./ownAiInNote";

export interface MissingProgramState {
  readonly pairing: AgentPairing;
  readonly conversationId: string | null;
  readonly ask: NoteAsk | null;
}

export const useMissingProgram = create<{
  byMind: Readonly<Record<string, MissingProgramState>>;
}>(() => ({ byMind: {} }));

const useSendError = create<{
  byMind: Readonly<Record<string, unknown>>;
}>(() => ({ byMind: {} }));

export const useNoteAskSendError = (mindId: string): unknown =>
  useSendError((state) => (mindId in state.byMind ? state.byMind[mindId] : null));

export function setNoteAskSendError(mindId: string, error: unknown): void {
  useSendError.setState((state) => ({ byMind: { ...state.byMind, [mindId]: error } }));
}

export function recordNoteAskSendError(mindId: string, error: unknown): void {
  logCaught(error);
  setNoteAskSendError(mindId, error);
}

export function clearNoteAskSendError(mindId: string): void {
  if (!(mindId in useSendError.getState().byMind)) return;
  useSendError.setState((state) => {
    const { [mindId]: _gone, ...rest } = state.byMind;
    return { byMind: rest };
  });
}

const STALE_PAIRING_REFUSALS = new Set([
  "error.agent.notConnected",
  "error.agent.notConnectedNamed",
  "error.agent.cantAsk",
  "error.agent.cantAskNamed",
]);

/** Dismisses stale disconnected-AI refusal notices once a refreshed send runs (#4442). */
export function clearStalePairingRefusals(): void {
  const notices = useNotices.getState();
  for (const notice of notices.errors) {
    if (notice.wording && STALE_PAIRING_REFUSALS.has(notice.wording.key)) {
      notices.dismissError(notice.id);
    }
  }
}

/**
 * Picks the Note's preferred pairing when still readable, else a readable pairing that already
 * holds an active conversation in this window when the newest pairing is an unused, unseeded one
 * (so connecting a second AI never yanks an open Note away from its active AI), else the first
 * available one.
 */
export const preferredAgentFor = <T extends { id: string; lastUsedAt?: string | null }>(
  agents: readonly T[],
  preferredId: string,
  activeByPairing?: Readonly<Record<string, string | null>>,
  seeded?: Readonly<Record<string, true>>,
): T | null =>
  (preferredId ? agents.find((each) => each.id === preferredId) : undefined) ??
  (activeByPairing && agents[0] && !seeded?.[agents[0].id] && !agents[0].lastUsedAt
    ? (agents.find((each) => Boolean(activeByPairing[each.id])) ??
      agents.find((each) => Boolean(seeded?.[each.id])))
    : undefined) ??
  agents[0] ??
  null;

export const activeAgentFor = <T extends { id: string; lastUsedAt?: string | null }>(
  agents: readonly T[],
  mindId: string,
  columns: {
    selectedPairingByMind: Readonly<Record<string, string>>;
    activeByPairing: Readonly<Record<string, string | null>>;
    seeded: Readonly<Record<string, true>>;
  },
): T | null =>
  preferredAgentFor(
    agents,
    columns.selectedPairingByMind[mindId] ?? "",
    columns.activeByPairing,
    columns.seeded,
  );

/** Keeps a missing-program refusal attached to the Note where it happened across refreshes (#4442). */
export function keepMissingProgramProblem(
  mindId: string,
  pairing: AgentPairing,
  conversationId: string | null,
  ask: NoteAsk,
): void {
  useMissingProgram.setState((state) => ({
    byMind: { ...state.byMind, [mindId]: { pairing, conversationId, ask } },
  }));
}

/** Clears any retained missing-program refusal once the Note moves on to another request (#4442). */
export function clearMissingProgramProblem(mindId: string): void {
  if (!(mindId in useMissingProgram.getState().byMind)) return;
  useMissingProgram.setState((state) => {
    const { [mindId]: _gone, ...rest } = state.byMind;
    return { byMind: rest };
  });
}

/** Drops retained missing-program pills for pairings that were disconnected. */
export function pruneDisconnectedMissingPrograms(liveIds: ReadonlySet<string>): void {
  const current = useMissingProgram.getState().byMind;
  let changed = false;
  const next: Record<string, MissingProgramState> = {};
  for (const [mindId, entry] of Object.entries(current)) {
    if (liveIds.has(entry.pairing.id)) next[mindId] = entry;
    else changed = true;
  }
  if (changed) useMissingProgram.setState({ byMind: next });
}

/** Clears any stale pairing refusals and retained missing-program problem once a request goes (#4442). */
export function clearAfterSend(mindId: string): void {
  clearMissingProgramProblem(mindId);
  clearNoteAskSendError(mindId);
  clearStalePairingRefusals();
}

/** Records a start problem: missing programs stay visible on the Note while refreshing candidates (#4442). */
export function recordProblemOutcome(
  mindId: string,
  problem: string,
  pairing: AgentPairing,
  conversationId: string | null,
  ask: NoteAsk,
  refresh: () => Promise<unknown>,
): void {
  if (problem === "missing") {
    keepMissingProgramProblem(mindId, pairing, conversationId, ask);
    void refresh();
  } else {
    clearMissingProgramProblem(mindId);
  }
}

/** Dismisses a retained missing-program pill while keeping the box mounted if no other program remains. */
export function dismissMissingProgramPill(mindId: string, hasLiveAgent: boolean): void {
  const current = useMissingProgram.getState().byMind[mindId];
  if (!current) return;
  if (hasLiveAgent) {
    clearMissingProgramProblem(mindId);
    return;
  }
  if (current.ask === null) return;
  useMissingProgram.setState((state) => ({
    byMind: { ...state.byMind, [mindId]: { ...current, ask: null } },
  }));
}

export const useMissingProgramFor = (mindId: string): MissingProgramState | undefined =>
  useMissingProgram((state) => state.byMind[mindId]);

export const missingPairingNow = (mindId: string): AgentPairing | null =>
  useMissingProgram.getState().byMind[mindId]?.pairing ?? null;

export const shownAgentName = (
  live: AgentPairing | null,
  missing: MissingProgramState | undefined,
  format: (pairing: AgentPairing) => string,
): string => {
  const shown = live ?? missing?.pairing ?? null;
  return shown ? format(shown) : "";
};

export const useNoteAskShownFor = (
  mindId: string,
  hidden: boolean,
  agent: AgentPairing | null,
): boolean => {
  const retained = useMissingProgramFor(mindId);
  return agent !== null || (hidden && retained !== undefined);
};

/** Resolves pairing, shown conversation (keeping a missing-program pill/row), and next send target (#4442). */
export function resolveActiveConversationTarget(
  live: AgentPairing | null,
  missing: MissingProgramState | undefined,
  pairingConvId: string | null,
  pairingSeeded: boolean,
  activeAsk: NoteAsk | undefined,
): {
  pairing: AgentPairing | null;
  conversationId: string | null;
  sendId: string | null;
  seeded: boolean;
  ask: NoteAsk | undefined;
} {
  const showingMissing = missing !== undefined && missing.ask !== null;
  return {
    pairing: live ?? missing?.pairing ?? null,
    conversationId: showingMissing ? (missing.conversationId ?? pairingConvId) : pairingConvId,
    sendId: live ? pairingConvId : (missing?.conversationId ?? null),
    seeded: live ? pairingSeeded : true,
    ask: showingMissing ? (missing.ask ?? undefined) : activeAsk,
  };
}

/** Reads `mindId`'s active conversation while preserving any retained missing-program failure (#4442). */
export function useActiveConversationState(
  mindId: string,
  live: AgentPairing | null,
  readColumn: <T>(
    pick: (state: {
      activeByPairing: Readonly<Record<string, string | null>>;
      seeded: Readonly<Record<string, true>>;
    }) => T,
  ) => T,
  readAsk: (
    pick: (state: {
      byConversation: Readonly<Record<string, NoteAsk>>;
      pendingByPairing: Readonly<Record<string, NoteAsk>>;
    }) => NoteAsk | undefined,
  ) => NoteAsk | undefined,
) {
  const retained = useMissingProgramFor(mindId);
  const pairingId = (live ?? retained?.pairing)?.id ?? "";
  const convId = readColumn((state) =>
    pairingId ? (state.activeByPairing[pairingId] ?? null) : null,
  );
  const seeded = readColumn((state) => (pairingId ? Boolean(state.seeded[pairingId]) : false));
  const ask = readAsk((state) =>
    convId !== null
      ? state.byConversation[convId]
      : ((pairingId ? state.pendingByPairing[pairingId] : undefined) ??
        state.pendingByPairing[mindId]),
  );
  return resolveActiveConversationTarget(live, retained, convId, seeded, ask);
}
