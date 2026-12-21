import { daysAfter } from "../../../../shared/dates";
import { formatResetTime } from "../../cost";
import type { useT } from "../../i18n";
import type { NoteAsk } from "../../ownAiInNote";

type Translate = ReturnType<typeof useT>;

export function failureProblemText(
  t: Translate,
  language: "en" | "zh-CN",
  ask: Pick<NoteAsk, "problem" | "agent" | "limit" | "versions"> & { client?: string | null },
): string {
  if (ask.problem === "read-only") return t("noteAsk.readOnly", { agent: ask.agent });
  if (ask.problem === "signed-out" && ask.client === "custom-acp") {
    return t("noteAsk.problem.signed-out.custom", { agent: ask.agent });
  }
  if (ask.problem === "plan-limit") {
    const limitBase =
      ask.limit?.kind === "plan"
        ? t("noteAsk.problem.planLimit.plan", { agent: ask.agent })
        : ask.limit?.kind === "key"
          ? t("noteAsk.problem.planLimit.key", { agent: ask.agent })
          : t("noteAsk.problem.plan-limit", { agent: ask.agent });
    const resetSuffix =
      ask.limit?.resetsAt && !Number.isNaN(Date.parse(ask.limit.resetsAt))
        ? `${language === "zh-CN" ? "" : " "}${t(
            daysAfter(ask.limit.resetsAt) === 0
              ? "noteAsk.problem.planLimit.resetsAt"
              : "noteAsk.problem.planLimit.resetsOn",
            { time: formatResetTime(ask.limit.resetsAt, language) },
          )}`
        : "";
    return `${limitBase}${resetSuffix}`;
  }
  return t(`noteAsk.problem.${ask.problem ?? "failed"}`, {
    agent: ask.agent,
    found: ask.versions?.found ?? "",
    lowest: ask.versions?.lowest ?? "",
  });
}

/** The one-line text shown on the request pill once a request has landed (#4392). */
export function landedLineWords(
  t: Translate,
  ask: Pick<NoteAsk, "endedAtAsk" | "problem" | "agent" | "newest" | "reply">,
  kept: string | null,
  firstWords: (text: string) => string,
): string {
  if (ask.endedAtAsk) return t("ownAsk.endedAtAsk", { agent: ask.agent });
  if (ask.problem === "writing-in-reply") return t("noteAsk.problem.writing-in-reply");
  return kept ?? firstWords(ask.newest ?? ask.reply);
}
