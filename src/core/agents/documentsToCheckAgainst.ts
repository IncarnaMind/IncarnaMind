import type { ScopeRefusal } from "../answers/checks/chosenScopeReach";
import type { AgentPairing } from "../api";

/** What a check on the User's own AI is told of the Documents before any request is spent. */
export interface DocumentsToCheckAgainst {
  /** Settles once the files saved again that the check searches are read, or waited for long enough. */
  documentsCurrent?(stop: AbortSignal, mindId: string, allDocuments: boolean): Promise<void>;
  /**
   * Why the Note's check would search no Document (#4244), or reach past what the AI may read
   * (#4292).
   */
  emptyScope(mindId: string, allDocuments: boolean, pairing: AgentPairing): ScopeRefusal | null;
}
