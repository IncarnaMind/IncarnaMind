/** The one step Home offers, in words. */
import type { Language } from "../../core/language";
import { mindName } from "../../shared/naming";
import type { HomeNextStep } from "./homeNextStep";
import type { Translate } from "./notCheckedWords";

const NAME_MARK = "\u0000";

export function nextStepParts(
  step: HomeNextStep,
  t: Translate,
  language: Language,
): { before: string; name: string | null; after: string } {
  const split = (template: string, name: string) => {
    const [before = "", after = ""] = template.split(NAME_MARK);
    return { before, name, after };
  };
  const inWorkbook = "file" in step && step.file.workbook === true;
  if (step.kind === "check" && step.again) {
    const key = inWorkbook ? "home.next.checkAgain.item" : "home.next.checkAgain";
    return split(
      t(step.count === 1 ? `${key}.one` : key, {
        mind: NAME_MARK,
        count: new Intl.NumberFormat(language).format(step.count),
      }),
      "file" in step ? step.file.name : mindName(step.note.mind) || t("mind.untitled"),
    );
  }
  if ("file" in step) {
    const key = inWorkbook ? "home.next.look.item" : "home.next.look";
    return step.kind === "check"
      ? split(t("home.next.check", { mind: NAME_MARK }), step.file.name)
      : split(
          t(step.count === 1 ? `${key}.one` : key, {
            mind: NAME_MARK,
            count: new Intl.NumberFormat(language).format(step.count),
          }),
          step.file.name,
        );
  }
  if (step.kind === "exported") return { before: t("home.next.exported"), name: null, after: "" };
  const mind = mindName(step.note.mind) || t("mind.untitled");
  const state = step.note.state;
  // Amber for an unread file in the check's own scope, with no claim to look at: the badge's words.
  if (step.kind === "look" && state && state.look === 0 && state.unread > 0) {
    return split(
      t("home.next.unread", {
        mind: NAME_MARK,
        files: t(state.unread === 1 ? "unread.count.one" : "unread.count", {
          count: new Intl.NumberFormat(language).format(state.unread),
        }),
      }),
      mind,
    );
  }
  if (step.kind === "look") {
    return split(
      t(step.count === 1 ? "home.next.look.one" : "home.next.look", {
        mind: NAME_MARK,
        count: new Intl.NumberFormat(language).format(step.count),
      }),
      mind,
    );
  }
  return split(t(`home.next.${step.kind}`, { mind: NAME_MARK }), mind);
}
