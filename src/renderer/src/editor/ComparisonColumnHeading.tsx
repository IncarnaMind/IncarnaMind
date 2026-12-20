import type { ComparisonQuestion } from "../../../core/api";
import { comparisonLabelOf } from "../../../shared/comparisons";

/** A comparison table's column heading (#1833): its own label, or its Question, read in full on hover. */
export function ComparisonColumnHeading({
  question,
  lastShown,
}: {
  question: ComparisonQuestion;
  lastShown: boolean;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: a heading cell of the table's grid, which the editor draws as a node view.
    <div
      className="comparison-question"
      role="columnheader"
      data-testid="comparison-question"
      data-question-id={question.id}
      data-last-shown={lastShown || undefined}
      title={question.text}
    >
      <span className="comparison-question-label">{comparisonLabelOf(question)}</span>
    </div>
  );
}
