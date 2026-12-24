import type { Logger } from "../adapters";
import type { AgentLaunch } from "../api";
import type { OwnAiRunRequest } from "./ownAiRunRequest";

export interface CheckRunGrant {
  launch: AgentLaunch;
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  setModel?(model: string | null): void;
  /** What a whole check's run may put in its instructions, so its pages needn't bring it (#4036). */
  rules?: NonNullable<OwnAiRunRequest["rules"]>;
  end(): Promise<void>;
}

/** Ends a run's grant: one whose end fails is logged, and its check still ends (#3961). */
export async function endGrant(grant: CheckRunGrant, log: Logger): Promise<void> {
  try {
    await grant.end();
  } catch (error) {
    log.warn("agents.ownCheckGrantEnd", { error: error instanceof Error ? error.name : "unknown" });
  }
}
