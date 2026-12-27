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
