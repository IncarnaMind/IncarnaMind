import type { AgentPairing, NoteTurn } from "../../../../core/api";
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
