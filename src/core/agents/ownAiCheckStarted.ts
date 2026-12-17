import type { AgentPairing, MindCheckEarly, OwnAiCheckProblem, SearchScope } from "../api";

/**
 * How a Check pressed with no model set up went to the User's own AI (ADR-0032): "started", in the
 * background on that agent, its end told by "agents.ownCheck"; "link", no agent can run it so, and
 * the User's AI is asked by its link as before; "stopped", the User pressed Stop before it began;
 * "problem", the agent that would run it can't now.
 */
export type OwnAiCheckStart =
  /**
   * `conversationId` and `turnId` where a program with no background Check asks in the Note's
   * conversation instead (#4343): the turn its request went in.
   */
  | {
      kind: "started";
      pairing: AgentPairing;
      progress?: { done: number; total: number };
      conversationId?: string;
      turnId?: string;
    }
  | { kind: "link" }
  | { kind: "stopped" }
  | {
      kind: "problem";
      pairing: AgentPairing;
      problem: OwnAiCheckProblem;
      /** For "too-old": the version found and the lowest IncarnaMind needs. */
      versions?: { found: string; lowest: string };
      /** For "no-documents": the Search scope the User chose for the Note, which holds none (#4292). */
      chosen?: { scope: SearchScope; onlyLeftOut: boolean };
    };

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
