import type { AgentPairing, SearchScope } from "../../core/api";
import type { AskedInConversation } from "./askedInConversation";
import type { OwnCheckFailure } from "./ownCheckWords";

export type AskedFor =
  | { kind: "check"; mindId: string }
  | { kind: "change" | "explain"; mindId: string };

export type AskedState = "asked" | "working" | "quiet" | "failed";

export interface AgentAsked extends AskedInConversation {
  agent: AgentPairing;
  for: AskedFor;
  /** The request was copied for the User to paste, not typed in the agent's app. */
  copied: boolean;
  state: AskedState;
  /** ISO 8601, UTC: a call before it isn't about this request. */
  at: string;
  /** Whether a call about it came: from then on, any call of that connection says it is still at work. */
  seen: boolean;
  /** IncarnaMind runs it on the agent in the background, and says when it ends (#3606). */
  background?: true;
  /** How many of the sentences that background check judges have a result so far (#3946). */
  progress?: { done: number; total: number };
  /** Nothing has come from its program for a minute (#4995). */
  silent?: true | "unreached";
  /**
   * Why the run didn't finish whole, with versions for one too old or unkept count (#3961);
   * `marked`, some of its marks landed before it stopped (#3955).
   */
  problem?: OwnCheckFailure & {
    marked?: true;
    /** The Note's own Search scope, which held nothing to check against (#4292). */
    chosen?: { scope: SearchScope; onlyLeftOut: boolean };
  };
}
