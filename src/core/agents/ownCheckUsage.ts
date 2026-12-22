import type { AgentPairing } from "../api";
import { checkRunFields, createCheckVerdictTracker } from "../ownAiUsage";
import { aiProgramOf, type UsageEventFields } from "../usageEvents";

type CheckRunInput = Parameters<typeof checkRunFields>[0];

/** What `check_run` counts of one check (#4048): nothing once usage data went off while it ran. */
export function createOwnCheckUsage(
  options: {
    clock?(): number;
    usageEnabled?(): boolean;
    onCheckRun?(fields: UsageEventFields<"check_run">): void;
    lifetime: AbortSignal;
  },
  /** The checks counted now; calling one stops its count. */
  active: Set<() => void>,
  run: { startedBy: CheckRunInput["startedBy"]; pairing: AgentPairing },
) {
  const clock = options.clock ?? Date.now;
  const startedAtMs = clock();
  const verdicts = createCheckVerdictTracker();
  let counted = options.usageEnabled?.() ?? true;
  const drop = () => {
    counted = false;
  };
  if (counted) active.add(drop);
  return {
    verdicts,
    end: () => active.delete(drop),
    count(outcome: CheckRunInput["outcome"]): void {
      if (!counted || options.lifetime.aborted || options.usageEnabled?.() === false) return;
      options.onCheckRun?.(
        checkRunFields({
          startedBy: run.startedBy,
          program: aiProgramOf(run.pairing.client),
          outcome,
          durationMs: clock() - startedAtMs,
          verdicts: verdicts.summary(),
        }),
      );
    },
  };
}
