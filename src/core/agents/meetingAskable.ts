import type { AgentPairing } from "../api";

interface AskableAgents {
  askable(
    mindId: string | null,
    documentId?: string,
    options?: { hosted?: boolean },
  ): AgentPairing[];
  isTickedOnly(pairingId: string): boolean;
}

/** Pairings that may answer meeting summaries, briefs, and call help: external pairings while enabled, plus ticked-only hosted pairings. */
export function meetingAskable(
  agents: AskableAgents,
  mindId: string | null,
  documentId?: string,
): AgentPairing[] {
  return [
    ...agents.askable(mindId, documentId),
    ...agents
      .askable(mindId, documentId, { hosted: true })
      .filter((each) => agents.isTickedOnly(each.id)),
  ];
}

export function findMeetingAgent(
  agents: AskableAgents,
  mindId: string | null,
  pairingId: string,
  documentId?: string,
): AgentPairing | undefined {
  return meetingAskable(agents, mindId, documentId).find((each) => each.id === pairingId);
}
