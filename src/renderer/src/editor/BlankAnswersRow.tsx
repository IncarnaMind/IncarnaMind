import type { BlankAnswer } from "../../../shared/noteHealth";
import { useLanguage, useT } from "../i18n";

/** How many of a form's questions have no answer (#5137): a fact and no mark; a press goes to the next. */
export function BlankAnswersRow({
  blanks,
  testId,
  onNext,
}: {
  blanks: readonly BlankAnswer[];
  testId: string;
  onNext: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  if (blanks.length === 0) return null;
  const words = t(blanks.length === 1 ? "health.blankAnswers.one" : "health.blankAnswers", {
    count: new Intl.NumberFormat(language).format(blanks.length),
  });
  return (
    <button
      type="button"
      data-testid={testId}
      data-count={blanks.length}
      className="check-row"
      aria-label={t("health.next", { part: words })}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onNext}
    >
      <span className="check-row-mark" />
      <span className="check-row-text">{words}</span>
    </button>
  );
}
