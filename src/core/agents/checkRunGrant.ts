import type { Logger } from "../adapters";
import type { AgentLaunch } from "../api";
import type { CheckRun } from "./askedChecks";
import type { OwnAiRunRequest } from "./ownAiRunRequest";
import type { OwnAiChecksOptions } from "./ownRunOptions";
import { type CheckTarget, widensToAllDocuments } from "./ownRunPrompts";

export interface CheckRunGrant {
  launch: AgentLaunch;
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  setModel?(model: string | null): void;
  /** What a whole check's run may put in its instructions, so its pages needn't bring it (#4036). */
  rules?: NonNullable<OwnAiRunRequest["rules"]>;
  end(): Promise<void>;
}

export type CheckRunExtras = Pick<
  CheckRun,
  "onShareChanged" | "nothingAsked" | "handedOn" | "goesOn" | "allDocuments"
>;

/** The grant one run of a check of `target` works on. */
export function openRunGrant(
  options: Pick<OwnAiChecksOptions, "checkGrant" | "replyCheckGrant">,
  target: CheckTarget,
  run: { pairingId: string } & Omit<CheckRun, "kind" | "mindId" | "tools" | "reply">,
): CheckRunGrant {
  if (target.kind === "reply" && options.replyCheckGrant) {
    return options.replyCheckGrant(
      run.pairingId,
      target.turnId,
      target.scopeMindId,
      run.stopped,
      run.called,
      run.onRepeated,
      run.runPrefix,
      run.stoppedFor,
      run.requestTrace,
    );
  }
  return options.checkGrant(
    run.pairingId,
    target.scopeMindId,
    run.stopped,
    run.share,
    run.called,
    run.onRepeated,
    run.runPrefix,
    run.stoppedFor,
    run.onShareTask,
    run.requestTrace,
    run.narrow,
    {
      onShareChanged: run.onShareChanged,
      nothingAsked: run.nothingAsked,
      handedOn: run.handedOn,
      goesOn: run.goesOn,
      ...(widensToAllDocuments(target) && { allDocuments: true }),
    },
  );
}

/** Ends a run's grant: one whose end fails is logged, and its check still ends (#3961). */
export async function endGrant(grant: CheckRunGrant, log: Logger): Promise<void> {
  try {
    await grant.end();
  } catch (error) {
    log.warn("agents.ownCheckGrantEnd", { error: error instanceof Error ? error.name : "unknown" });
  }
}
