import { type ReactNode, useRef } from "react";
import { BlankAnswersRow } from "../editor/BlankAnswersRow";
import type { FileCheckView } from "../fileCheck";

/** A file's unanswered questions (#5137), as its card's row; each press shows the next, the card closed between. */
export function useFileBlanks(
  file: FileCheckView | null,
  show: (page: number | null, words: string) => void,
): ReactNode {
  const last = useRef(-1);
  const blanks = file?.evaluation.health.blankAnswers ?? [];
  if (blanks.length === 0) return null;
  const goToNext = () => {
    const next = blanks.find(({ at }) => at > last.current) ?? blanks[0];
    if (!next) return;
    last.current = next.at;
    show(file?.verification?.pages[next.blockId] ?? null, next.words);
  };
  return (
    <div className="check-rows">
      <BlankAnswersRow blanks={blanks} testId="file-blank-answers" onNext={goToNext} />
    </div>
  );
}
