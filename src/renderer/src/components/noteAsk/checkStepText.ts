import type { NoteCheckStep, OwnAiCheckProblem } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import type { useT } from "../../i18n";
import type { StepStatus } from "./StepIcon";

type Translate = ReturnType<typeof useT>;

function problemMessage(
  problem: OwnAiCheckProblem,
  agent: string,
  versions: NoteCheckStep["versions"],
  t: Translate,
): string {
  if (problem === "no-documents") return t("checks.problem.no-documents.all");
  return t(`agents.ownCheck.problem.${problem}` as MessageKey, { agent, ...versions });
}

/** Step status icon override for a whole-Note `check_this_note` step (#4138). */
export function checkStepStatus(check: NoteCheckStep): StepStatus | undefined {
  if (check.state === "checking") return "running";
  if (check.state === "stopped") return "stopped";
  if (check.state === "failed" || check.state === "unavailable") return "failed";
  return undefined;
}

/** Plain localized text for a whole-Note `check_this_note` step (#4138). */
export function checkStepText(check: NoteCheckStep, t: Translate): string {
  if (check.state === "checking") {
    const key = check.joined ? "noteAsk.doing.check_mind.joined" : "noteAsk.doing.check_mind";
    return check.checkedBy ? t(`${key}.by`, { agent: check.checkedBy }) : t(key);
  }
  if (check.state === "checked") {
    const key = check.partly ? "noteAsk.did.check_mind.partly" : "noteAsk.did.check_mind";
    return check.checkedBy ? t(`${key}.by`, { agent: check.checkedBy }) : t(key);
  }
  if (check.state === "unavailable") {
    return t("agents.check.conversationUnavailable");
  }
  const { problem } = check;
  const kept = (why: string) => (check.partly ? t("agents.ownCheck.marksStay", { why }) : why);
  if (problem && problem !== "user" && problem !== "app-closed") {
    const checker = check.agent ?? check.checkedBy ?? "";
    return kept(problemMessage(problem, checker, check.versions, t));
  }
  if (check.state === "failed") return t("noteColumn.failed.step");
  return check.partly ? kept(t("noteAsk.stopped")) : t("noteColumn.saved.notChecked.cancelled");
}
