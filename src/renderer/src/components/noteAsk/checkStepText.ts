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
    return check.checkedBy
      ? t("noteAsk.doing.check_mind.by", { agent: check.checkedBy })
      : t("noteAsk.doing.check_mind");
  }
  if (check.state === "checked") {
    return check.checkedBy
      ? t("noteAsk.did.check_mind.by", { agent: check.checkedBy })
      : t("noteAsk.did.check_mind");
  }
  if (check.state === "unavailable") {
    return t("agents.check.conversationUnavailable");
  }
  const checker = check.agent ?? check.checkedBy ?? "";
  if (check.state === "stopped") {
    if (!check.problem || check.problem === "user" || check.problem === "app-closed") {
      return t("noteColumn.saved.notChecked.cancelled");
    }
    return problemMessage(check.problem, checker, check.versions, t);
  }
  if (check.problem && check.problem !== "user" && check.problem !== "app-closed") {
    return problemMessage(check.problem, checker, check.versions, t);
  }
  return t("noteColumn.failed.step");
}
