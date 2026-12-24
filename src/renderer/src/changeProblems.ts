/** Why a call of an old Answer changed nothing in a Note, on its row. Only data and words. */
import type { AnswerToolCall, MindProblem } from "../../core/api";
import { REFUSAL_WORDS } from "../../shared/changeRefusals";
import type { Translate } from "./objects";

const field = (call: AnswerToolCall, name: string): string => {
  const value: unknown = call.input?.[name];
  return typeof value === "string" ? value : "";
};

/** The Mind a call names before it has changed one: the name it gave, else the Mind in focus. */
export const namedMind = (t: Translate, call: AnswerToolCall): string =>
  field(call, "mind") || field(call, "title") || t("mindCall.thisMind");

/** Why a call of a Minds' Tool changed nothing, in its row's words; null for one of no kind it knows. */
export function problemText(t: Translate, problem: MindProblem, mind: string): string | null {
  switch (problem.kind) {
    case "waiting":
      if (problem.mixed) return t("mindCall.failed.mixed", { mind });
      if (problem.count === 0) return t("mindCall.failed.waiting.some", { mind });
      return problem.count === 1
        ? t("mindCall.failed.waiting.one", { mind })
        : t("mindCall.failed.waiting", { mind, count: problem.count });
    case "no-mind":
      return t("mindCall.failed.noMind");
    case "not-found":
      return t("mindCall.failed.notFound", { name: problem.name });
    case "several":
      return t("mindCall.failed.several", { name: problem.name });
    case "not-picked":
      return t("mindCall.failed.notPicked", { name: problem.name });
    case "no-heading":
      return t("mindCall.failed.noHeading", { mind, heading: problem.heading });
    case "no-place":
      return t("mindCall.failed.noPlace", { mind, place: problem.place });
    case "several-places":
      return t(
        problem.adding ? "mindCall.failed.severalPlaces.add" : "mindCall.failed.severalPlaces",
        {
          mind,
          name: problem.name,
        },
      );
    case "no-words":
      return t("mindCall.failed.noWords", { mind, words: problem.words });
    case "several-words":
      return t("mindCall.failed.severalWords", { mind, words: problem.words });
    case "no-text":
      return t("mindCall.failed.noText", { mind });
    case "too-long":
      return t("mindCall.failed.tooLong", { mind });
    case "changed":
      return t("mindCall.failed.changed", { mind });
    case "content-not-own":
      return t("mindCall.failed.contentNotOwn", { mind });
    case "copy":
      return t("mindCall.failed.copy", { mind, text: problem.text });
    case "new-version":
      return t("mindCall.failed.newVersion", { mind, text: problem.text });
    case "stopped":
      return t("mindCall.failed.stopped", { mind });
    case "not-placed":
    case "misnamed":
    case "typed-tag":
    case "no-table":
    case "unplaced":
      return t(REFUSAL_WORDS[problem.kind].card, { mind });
    // The change card's own line, as a call's row says it, without the card's separator.
    case "missing-number":
      return t(REFUSAL_WORDS[problem.kind].card).replace(/^·\s*/u, "");
    case "uncited":
      return t("mindCall.failed.uncited", { mind });
    case "length":
      return t("mindCall.failed.length", { mind });
    case "call-markup":
      return t("mindCall.failed.callMarkup", { mind });
    case "no-chart":
      return t(`mindCall.failed.noChart.${problem.problem}`, { mind });
    case "new-mind":
      return t("mindCall.failed.newMind", { mind });
    case "local-mode":
      return t("mindCall.failed.localMode", { mind });
    case "not-ready":
      return t("mindCall.failed.notReady", { mind });
    case "model":
      return t("mindCall.failed.model", { mind });
    default:
      return null;
  }
}
