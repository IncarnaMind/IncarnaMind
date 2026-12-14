import type { AgentPairing, MindCheckEarly } from "../api";

/**
 * A check on the User's own AI started in the background (#3937), or in the Note's conversation on
 * a program with no background Check (#4343).
 */
export interface OwnAiCheckStarted {
  mindId: string;
  pairing: AgentPairing;
  at: string;
  /** The Note's conversation the Check asked in. */
  conversationId?: string;
  /** Its request waits behind one running in that conversation; it is told again once it starts. */
  queued?: true;
  progress?: { done: number; total: number };
  /** Checking marks held by the running Check when a window hydrates mid-run (#4036). */
  early?: MindCheckEarly;
}
