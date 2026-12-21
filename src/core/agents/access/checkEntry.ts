import { mindName } from "../../../shared/naming";
import { omittedChosenNotices } from "../../answers/checks/chosenScopeReach";
import type { Effect } from "../../api";
import { AgentRefusedError } from "../refusals";
import { within } from "../within";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCheckedNote } from "./checkedNote";
import type { createCheckTargets } from "./checkTargets";
import type { AgentThisNoteCheck } from "./checkTypes";
import { CHECK_WAIT_MS, READ_DOCUMENTS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { Done } from "./noteTypes";
import type { createAccessShow } from "./show";

export function createCheckEntry(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
  showMod: ReturnType<typeof createAccessShow>,
  checkedNoteMod: ReturnType<typeof createCheckedNote>,
): Pick<AgentAccess, "checkMind" | "checkThisNote"> & ThisType<AgentAccess> {
  const { call, deps, grant, t } = base;
  const { assertEditableMind, notStopped, stoppedCall } = callFormatMod;
  const { mindInScope } = notePagingMod;
  const { checkOf, noDocuments, notAsked, ownNote, stillReading } = checkTargetsMod;
  const { reachedRecord } = showMod;
  const { checkEnd, checkedNote, fitChecked } = checkedNoteMod;
  return {
    checkMind(input) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const known = deps.minds().find((mind) => mind.id === mindId);
      // Its marks are written into the Note, and its sentences go to the User's AI model.
      const effects: Effect[] = [
        READ_DOCUMENTS,
        { action: "write", scope: { kind: "mind", mindId } },
      ];
      return call("check_mind", known ? mindName(known) : "", effects, async (pairing) => {
        const mind = ownNote(pairing, input?.mindId);
        assertEditableMind(mind.id);
        const { running } = deps.checkRuns;
        const run = checkOf(pairing, mind.id);
        const outcome = await within(run, deps.checkWaitMs ?? CHECK_WAIT_MS);
        // Its end is told once: the call after starts a Check of what changed since.
        if (outcome && running.get(mind.id) === run) running.delete(mind.id);
        if (outcome && !outcome.asked) throw notAsked(outcome.reason, mind, pairing);
        const result = outcome?.result ?? null;
        if (result?.kind === "not-ready") throw notAsked("not-ready", mind, pairing);
        if (result?.kind === "local-mode") throw notAsked("local-mode", mind, pairing);
        if (result?.kind === "failed") {
          throw new AgentRefusedError(
            "failed",
            t("agents.check.failed", { message: result.error.message }),
          );
        }
        if (result?.kind === "no-documents") {
          throw result.unsearchable === "reading" ? stillReading() : noDocuments(mind, pairing);
        }
        const stopped =
          result?.kind === "cancelled"
            ? t("agents.check.stopped.user")
            : result?.kind === "checked" && result.stop
              ? t(`agents.check.stopped.${result.stop.reason}`)
              : null;
        const { note, listed, read, readsUnknown } = await checkedNote(mind.id);
        const status =
          !result || result.kind === "running"
            ? ("running" as const)
            : stopped
              ? ("stopped" as const)
              : ("checked" as const);
        const omitted =
          status === "running"
            ? []
            : omittedChosenNotices(deps.chosenScopeOmitted?.(mind.id), t, false);
        return {
          result: fitChecked(note, listed, (fitted) => ({
            mindId: mind.id,
            title: mindName(mind),
            status,
            stopped,
            ...(omitted.length > 0 && { message: omitted.join(" ") }),
            ...fitted,
          })),
          count: listed,
          documentIds: read,
          ...(readsUnknown && { readsUnknown: true }),
        };
      });
    },
    checkThisNote(requestSignal) {
      const front = grant?.kind === "conversation" ? grant.front : null;
      const known = front ? deps.minds().find((mind) => mind.id === front.mindId) : undefined;
      const name = known ? mindName(known) : "";
      const effects: Effect[] = front
        ? [{ action: "read", scope: { kind: "mind", mindId: front.mindId } }]
        : [];
      return call<AgentThisNoteCheck>("check_this_note", name, effects, async (pairing, hears) => {
        notStopped(hears);
        if (!front || !hears?.checkThisNote)
          throw new AgentRefusedError("invalid", t("agents.check.conversationOnly"));
        const mind = mindInScope(pairing, front.mindId);
        assertEditableMind(mind.id);
        const signal =
          requestSignal && hears.signal
            ? AbortSignal.any([requestSignal, hears.signal])
            : (requestSignal ?? hears.signal);
        if (signal?.aborted) throw stoppedCall(hears);
        const check = hears.checkThisNote();
        const settled = await within(check.result, deps.checkWaitMs ?? CHECK_WAIT_MS, signal);
        notStopped(hears);
        if (signal?.aborted) throw stoppedCall(hears);

        const done = (result: AgentThisNoteCheck): Done<AgentThisNoteCheck> => ({
          result,
          count: null,
          documentIds: [],
          summary: mindName(mind),
        });
        if (!settled) {
          const progress = check.progress();
          return done({ status: "running", ...(progress && { progress }) });
        }
        if (
          settled.kind === "link" ||
          (settled.kind === "problem" &&
            (settled.problem === "check-unsupported" || settled.problem === "managed-settings"))
        ) {
          return done({
            status: "unavailable",
            message: t("agents.check.conversationUnavailable"),
          });
        }
        if (settled.kind === "stopped")
          return done({ status: "stopped", message: t("agents.check.stopped.user") });
        const agent = settled.pairing.name;
        const problem = settled.kind === "problem" ? settled.problem : settled.end.problem;
        const versions = settled.kind === "problem" && settled.versions;
        const message = !problem
          ? t("agents.check.stopped.user")
          : problem === "no-documents"
            ? t("checks.problem.no-documents.all", { agent, ...versions })
            : t(`agents.ownCheck.problem.${problem}`, { agent, ...versions });
        if (settled.kind === "problem") return done({ status: "failed", message });
        const { record, chosenCovered } = await reachedRecord(mind.id);
        notStopped(hears);
        const { counts, ...results } = checkEnd(record, chosenCovered);
        const { canBeCited, supported, ...otherCounts } = counts;
        const end = { ...results, counts: { ...otherCounts, supported: supported + canBeCited } };
        const omitted = omittedChosenNotices(deps.chosenScopeOmitted?.(mind.id), t, false);
        if (settled.end.outcome === "landed") {
          return done({
            status: "checked",
            ...end,
            ...(omitted.length > 0 && { message: omitted.join(" ") }),
          });
        }
        return done({ status: settled.end.outcome, message, ...end });
      });
    },
  };
}
