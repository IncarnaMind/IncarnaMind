import { useEffect } from "react";
import { useDismissOnEscape } from "../escapeDismiss";
import { useT } from "../i18n";
import { type ActionPlace, useActionProblems } from "../mutate";
import { ProblemLine, ProblemMark } from "./ProblemLine";

/**
 * One plain problem line shown where a refused action was taken (#231, DESIGN.md Problems):
 * amber mark, plain localized sentence, one action button, dismissed with Esc or by acting again.
 */
export function ActionProblemLine({
  place,
  className = "",
}: {
  place: ActionPlace;
  className?: string;
}) {
  const t = useT();
  const problem = useActionProblems((state) => state.problems.find((each) => each.place === place));
  useEffect(() => useActionProblems.getState().showPlace(place), [place]);
  useDismissOnEscape(problem !== undefined, () => {
    if (problem) useActionProblems.getState().dismiss(problem.id);
  });
  if (!problem) return null;
  return (
    <ProblemLine
      testId="action-problem"
      title={problem.title}
      className={className}
      action={{
        label: problem.action.label(t),
        testId: problem.action.testId ?? "action-problem-action",
        onClick: () => {
          const run = problem.action.run;
          useActionProblems.getState().dismiss(problem.id);
          void run();
        },
      }}
    >
      <ProblemMark />
      <span data-testid="action-problem-message">{problem.message(t)}</span>
    </ProblemLine>
  );
}
