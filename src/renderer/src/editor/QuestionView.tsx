import {
  NodeViewContent,
  NodeViewWrapper,
  type ReactNodeViewProps,
  useEditorState,
} from "@tiptap/react";
import { BLOCK_ID_ATTRIBUTE } from "../../../core/api";
import { ChevronDownLineIcon, SparkLineIcon } from "../components/icons";
import { useT } from "../i18n";
import { isQuestionFolded, toggleFold } from "./questionFold";

const text = (value: unknown) => (typeof value === "string" ? value : null);

/**
 * A Question from an earlier version: one quiet line in the interface's type,
 * at the Mind's text edge, with a small spark and a fold chevron in the left
 * margin (folding hides its Answer). No band and no box. Its text can be
 * edited; it is not asked again.
 */
export function QuestionView({ node, editor }: ReactNodeViewProps) {
  const t = useT();
  const questionId = text(node.attrs[BLOCK_ID_ATTRIBUTE]);
  const folded = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      questionId !== null && isQuestionFolded(current.state, questionId),
  });

  return (
    <NodeViewWrapper
      className="question-block"
      data-testid="question"
      data-question-id={questionId ?? undefined}
      data-folded={folded ? "true" : undefined}
    >
      <button
        type="button"
        contentEditable={false}
        data-testid="question-fold"
        aria-expanded={!folded}
        aria-label={t(folded ? "question.unfold" : "question.fold")}
        title={t(folded ? "question.unfold" : "question.fold")}
        disabled={!questionId}
        // Keep the cursor where it is.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (questionId) toggleFold(editor, questionId);
        }}
        className="question-fold"
      >
        <ChevronDownLineIcon className="question-fold-chevron" />
      </button>
      <SparkLineIcon aria-hidden="true" className="question-spark" />
      <div className="question-row">
        <span contentEditable={false} className="sr-only">
          {t("question.label")}
        </span>
        <NodeViewContent className="question-text" />
      </div>
    </NodeViewWrapper>
  );
}
