import type { Logger } from "../adapters";
import type { AgentLaunch } from "../api";

export interface CheckRunGrant {
  launch: AgentLaunch;
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  setModel?(model: string | null): void;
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
