import type { ReactNode } from "react";
import { ProblemMark } from "./ProblemLine";
import { errorTextClass } from "./ui";

/** What is wrong with a field, on a line under it: the amber mark, then the words in ink. */
export function FieldProblem({
  id,
  testId,
  children,
}: {
  id: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <span id={id} role="alert" data-testid={testId} className={`${errorTextClass} mt-1 block`}>
      <ProblemMark />
      {children}
    </span>
  );
}
