import { isRecord, MindReadOnlyError } from "../../errors";
import type { CallHears, CheckRefusalCause } from "../askedChecks";
import { isDiskFull } from "../newerVersionCheck";
import { AgentRefusedError, StoppedCall } from "../refusals";
import type { AccessStage4 } from "./base";
import type { AdmittedPairing, Done } from "./noteTypes";

export function createCheckRunState(base: AccessStage4) {
  const { checkedItem, checkRunIds, checkRuns, deps, grant, t, tasksGiven } = base;
  const checkRunIdFor = (targetId: string): string => {
    const existing = checkRunIds.get(targetId);
    if (existing) return existing;
    const created = deps.newId();
    if (checkRunIds.size >= 200) {
      const oldest = checkRunIds.keys().next().value;
      if (oldest !== undefined) checkRunIds.delete(oldest);
    }
    checkRunIds.set(targetId, created);
    return created;
  };
  const rotateCheckRunId = (targetId: string): void => {
    checkRunIds.delete(targetId);
    checkRunIdFor(targetId);
  };
  const reportRunScopeFor = (pairingId: string, targetId: string): string => {
    const runId = checkRunIdFor(targetId);
    if (grant?.kind === "check") return `${grant.runPrefix ?? ""}${runId}`;
    if (grant?.kind === "conversation" && grant.checkRunPrefix) {
      return `${grant.checkRunPrefix}${runId}`;
    }
    return `${deps.askedChecks.runId?.(pairingId, targetId) ?? "own"}:${runId}`;
  };
  /**
   * The run a `check_mind_yourself` call hands its part out in (#3961). A check the User asked for
   * is one run for as long as the ask holds; a check nobody asked for goes on in its run after a
   * report that didn't end it. Any other call begins a new run, in which refusals and kept-evidence
   * failures of an earlier one never count.
   */
  const checkRunOf = (pairingId: string, targetId: string): string => {
    const scope = reportRunScopeFor(pairingId, targetId);
    const run = checkRuns.get(targetId);
    if (run?.scope === scope && (run.going || deps.askedChecks.holds(pairingId, targetId))) {
      return scope;
    }
    for (const earlier of new Set([scope, ...(run ? [run.scope] : [])])) {
      deps.clearOutsideRun?.(earlier);
      deps.askedChecks.clearReportRefusals(pairingId, targetId, earlier);
    }
    rotateCheckRunId(targetId);
    const started = reportRunScopeFor(pairingId, targetId);
    checkRuns.set(targetId, { scope: started, going: false });
    return started;
  };
  /**
   * Stops a whole-call `report_check` loop once the same refusal repeats twice back-to-back within
   * one check run (#3961). "Still being read" never counts; a different reason, different sentences,
   * or success resets it.
   */
  const withReportRefusal =
    <T>(
      targetId: string,
      taskInput: unknown,
      resultsInput: unknown,
      run: (
        pairing: AdmittedPairing,
        hears: CallHears | null,
        runScope: string,
      ) => Promise<Done<T>> | Done<T>,
    ) =>
    async (pairing: AdmittedPairing, hears: CallHears | null): Promise<Done<T>> => {
      const runScope = reportRunScopeFor(pairing.id, targetId);
      try {
        return await run(pairing, hears, runScope);
      } catch (error) {
        if (error instanceof StoppedCall || error instanceof MindReadOnlyError) throw error;
        if (grant?.kind === "check" && isDiskFull(error)) throw error;
        const refused = error instanceof AgentRefusedError;
        if (!refused) deps.reportError(error);
        const problem = refused ? error.problem : "failed";
        // "Still being read" never counts toward a repeated refusal (#3961).
        if (refused && error.message === t("agents.check.reading")) throw error;
        const message = refused ? error.message : t("agents.problem.failed");
        const taskKey = typeof taskInput === "string" ? taskInput.trim() : "";
        const numericSentenceNumbers = Array.isArray(resultsInput)
          ? [
              ...new Set(
                resultsInput
                  .filter(
                    (each): each is { n: number } =>
                      isRecord(each) && typeof each.n === "number" && Number.isInteger(each.n),
                  )
                  .map((each) => each.n),
              ),
            ].sort((a, b) => a - b)
          : [];
        const sentenceNumbers = numericSentenceNumbers.join(",");
        const reasonKey =
          problem === "changed"
            ? `${problem}\0${taskKey}\0${sentenceNumbers}\0${message}`
            : `${problem}\0${sentenceNumbers}\0${message}`;
        if (targetId !== "") {
          const count = deps.askedChecks.recordReportRefusal(
            pairing.id,
            targetId,
            reasonKey,
            runScope,
          );
          if (count >= 2) {
            const cause: CheckRefusalCause =
              problem === "changed"
                ? "changed"
                : problem === "outside-scope"
                  ? "beyond-reach"
                  : "failed";
            const unkept = deps.finalizeUnkept?.(targetId, undefined, runScope) ?? 0;
            checkRuns.delete(targetId);
            checkedItem.ended(targetId);
            deps.askedChecks.end(pairing.id, targetId, {
              reason: "refused",
              cause,
              ...(unkept > 0 && { unkept }),
            });
            if (grant?.kind === "check") {
              grant.onRepeated?.({
                cause,
                tasks: [...tasksGiven],
                numbers: numericSentenceNumbers,
              });
            } else if (grant?.kind === "conversation") {
              hears?.onCheckRepeated?.(targetId, {
                cause,
                tasks: taskKey !== "" && tasksGiven.includes(taskKey) ? [taskKey] : [...tasksGiven],
                numbers: numericSentenceNumbers,
              });
            }
            throw new AgentRefusedError("repeated", `${message} ${t("agents.problem.repeated")}`);
          }
        }
        if (refused) throw error;
        throw new AgentRefusedError("failed", message);
      }
    };
  return { checkRunIdFor, rotateCheckRunId, reportRunScopeFor, checkRunOf, withReportRefusal };
}
