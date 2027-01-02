import type { Language } from "../../../core/language";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { notFoundCountWords } from "../../../shared/workbookNotFound";
import type { CheckButtonView } from "./checkButtonState";
import { type CardStage, leftUnchecked } from "./checkCardStage";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Neutral button view for an uncovered workbook/CSV with only Not-found cells (never "Checked"). */
export function notFoundButtonView(
  count: number,
  stage: CardStage | null | undefined,
  base: Pick<CheckButtonView, "count" | "short" | "tone" | "fresh" | "widest">,
  titled: (words: string) => string,
  t: Translate,
  language: Language,
): CheckButtonView {
  const words = notFoundCountWords(count, t, language);
  const partly = leftUnchecked(stage ?? null) ? t("checks.head.partly") : null;
  return {
    ...base,
    kind: "checked",
    words: partly ?? words,
    short: new Intl.NumberFormat(language).format(count),
    title: partly === null ? titled(words) : `${partly} · ${titled(words)}`,
    tone: "neutral",
    mark: "notChecked",
  };
}
