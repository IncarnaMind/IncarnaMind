import type { AgentPairing, NoteTurn, NoteTurnChange } from "../../../../core/api";
import { hasListName } from "../agents/agentWords";

/** Short runner name for a pairing in a Note's conversation (e.g. "Codex" rather than "ChatGPT app and Codex"). */
export const pairingRunnerName = (pairing: Pick<AgentPairing, "name" | "client">): string =>
  pairing.client === "codex" && hasListName(pairing) ? "Codex" : pairing.name;

/** Short runner name for a stored turn in a Note's conversation. */
export const turnAgentName = (
  turn: Pick<NoteTurn, "agent" | "client">,
  fallback: string,
): string =>
  turn.agent
    ? pairingRunnerName({
        name: turn.agent,
        client: turn.client ?? null,
      })
    : fallback;

/** Waiting-change entries carried by a stored turn's persisted Note change cards. */
export const waitingNotesOf = (changes: readonly NoteTurnChange[] | undefined) =>
  (changes ?? []).flatMap((each) =>
    each.waiting > 0 ? [{ mindId: each.mindId, title: each.title, count: each.waiting }] : [],
  );

/** Created-Note entries carried by a stored turn's persisted Note change cards. */
export const madeNotesOf = (changes: readonly NoteTurnChange[] | undefined) =>
  (changes ?? []).flatMap((each) =>
    each.created ? [{ mindId: each.mindId, title: each.title }] : [],
  );

/**
 * Whether a question shows its Note's name above it: only when the conversation spans more than
 * one Note or this question belongs to another Note than the one on screen, and only where the
 * Note starts or changes.
 */
export const showTurnNoteLabel = (
  turns: readonly Pick<NoteTurn, "mindId">[],
  index: number,
  frontMindId: string,
): boolean => {
  const turn = turns[index];
  if (!turn) return false;
  const multipleNotes = turns.some((each) => each.mindId !== turns[0]?.mindId);
  if (!multipleNotes && turn.mindId === frontMindId) return false;
  return index === 0 || turns[index - 1]?.mindId !== turn.mindId;
};
