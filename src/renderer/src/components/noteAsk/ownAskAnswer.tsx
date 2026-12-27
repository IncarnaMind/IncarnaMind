import { useCallback, useState } from "react";
import type { NoteAnswer } from "../../../../core/api";
import { errorMessage } from "../../errors";
import { useT } from "../../i18n";
import { answerInNote } from "../../ownAiInNote";
import { ProblemLine } from "../ProblemLine";

export function useAnswerQuestion(conversationId: string | null, questionId: string) {
  const key = `${conversationId ?? ""}:${questionId}`;
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null);
  const send = useCallback(
    (chosen: NoteAnswer) => {
      if (!conversationId) return;
      setFailed(null);
      void answerInNote(conversationId, questionId, chosen).catch((caught: unknown) =>
        setFailed({ key, error: caught }),
      );
    },
    [conversationId, key, questionId],
  );
  return { error: failed?.key === key ? failed.error : null, send };
}

export function AnswerProblem({ error }: { error: unknown }) {
  const t = useT();
  if (error === null) return null;
  return (
    <ProblemLine
      testId="own-ask-answer-problem"
      className="pt-1.5 text-small leading-[18px] text-ink-meta"
    >
      {errorMessage(error, t)}
    </ProblemLine>
  );
}
