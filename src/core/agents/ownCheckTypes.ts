import type { AgentPairing, MindCheckEarly } from "../api";

/** A check on the User's own AI started in the background (#3937). */
export interface OwnAiCheckStarted {
  mindId: string;
  pairing: AgentPairing;
  at: string;
  progress?: { done: number; total: number };
  /** Checking marks held by the running Check when a window hydrates mid-run (#4036). */
  early?: MindCheckEarly;
}
