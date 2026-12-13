import { useEffect, useId, useMemo, useRef } from "react";
import type { ConversationAnswer, ConversationQuestion } from "../../../core/api";
import { answerBlocks, hasText } from "../../../shared/answerBlocks";
import { figureRunsOfAnswer } from "../../../shared/figureRuns";
import { conversationName } from "../../../shared/naming";
import { citedBy } from "../answerSteps";
import { CallStartsContext, useCallStarts } from "../callStarts";
import { AskedQuoteLines } from "../editor/AskedQuotes";
import { ConversationIdContext } from "../editor/mindContext";
import { useT } from "../i18n";
import {
  clearSoughtOldConversation,
  closeOldConversation,
  useOldConversationSheet,
} from "../oldConversationSheet";
import { AnswerText } from "./assistant/AnswerText";
import { CloseLineIcon } from "./icons";
import { dialogFrameClass } from "./ui";
import { useBackdropClose, useModal } from "./useModal";

/** How long an Answer linked from a Note or ⌘K stays flashed. */
const SOUGHT_MS = 1600;

/**
 * Plain read-only sheet for an earlier assistant conversation (#4273).
 * Shows the conversation's title, questions and Answers with working Citations,
 * and never mounts the retired assistant panel or offers any way to ask or retry.
 */
export function OldConversationSheet() {
  const t = useT();
  const titleId = useId();
  const openId = useOldConversationSheet((state) => state.openId);
  const conversation = useOldConversationSheet((state) => state.conversation);
  const messages = useOldConversationSheet((state) => state.messages);
  const sought = useOldConversationSheet((state) => state.sought);
  const open = openId !== null;
  const close = closeOldConversation;
  const dialog = useModal(open, { focusDialog: true });
  useBackdropClose(dialog, close);
  const log = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll once the open conversation's messages mount.
  useEffect(() => {
    if (!sought) return;
    const answer = log.current?.querySelector<HTMLElement>(`[data-answer-id="${sought}"]`);
    if (!answer) return;
    answer.scrollIntoView({ block: "nearest" });
    const timer = setTimeout(() => clearSoughtOldConversation(sought), SOUGHT_MS);
    return () => clearTimeout(timer);
  }, [sought, messages]);

  const title = (conversation && conversationName(conversation)) || t("conversation.untitled");

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      onClose={close}
      data-testid="old-conversation-sheet"
      data-conversation-id={openId ?? undefined}
      aria-labelledby={titleId}
      className={`${dialogFrameClass} open:flex max-h-[min(760px,calc(100vh-48px))] w-[min(760px,calc(100vw-48px))] max-w-[760px] flex-col overflow-hidden focus:outline-none`}
    >
      {open && (
        <>
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-rule px-6 pt-5 pb-4">
            <div className="min-w-0 flex-1">
              <h2
                id={titleId}
                data-testid="old-conversation-title"
                title={title}
                className="truncate font-sans text-heading font-semibold text-ink"
              >
                {title}
              </h2>
              <p
                data-testid="old-conversation-readonly"
                className="mt-1 text-small leading-[18px] text-ink-meta"
              >
                {t("conversation.readOnly")}
              </p>
            </div>
            <button
              type="button"
              data-testid="old-conversation-close"
              aria-label={t("conversation.close")}
              title={t("conversation.close")}
              onClick={close}
              className="-mt-1 -mr-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-chip hover:text-ink focus-visible:outline-offset-0"
            >
              <CloseLineIcon />
            </button>
          </header>
          <div
            key={openId}
            ref={log}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable read-only log must be keyboard-scrollable.
            tabIndex={0}
            role="log"
            aria-label={t("assistant.log", { title })}
            data-testid="old-conversation-log"
            className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-6 pt-5 focus-visible:-outline-offset-2"
          >
            {messages.length === 0 ? (
              <p
                data-testid="old-conversation-empty"
                className="pb-6 text-ui leading-5 text-ink-meta"
              >
                {t("conversation.readOnly.empty")}
              </p>
            ) : (
              <div className="flex flex-col gap-4 pb-6">
                {messages.map((message) =>
                  message.kind === "question" ? (
                    <ReadOnlyQuestion key={message.id} question={message} />
                  ) : (
                    <ReadOnlyAnswer
                      key={message.id}
                      answer={message}
                      sought={message.id === sought}
                    />
                  ),
                )}
              </div>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}

function ReadOnlyQuestion({ question }: { question: ConversationQuestion }) {
  const t = useT();
  const about = question.focus?.selection ?? "";
  return (
    <div data-testid="old-conversation-question" className="assistant-question">
      <p className="assistant-question-bubble px-3 py-1.5">
        <span className="sr-only">{t("assistant.youAsked")}</span>
        {about.trim() !== "" && (
          <span
            data-testid="old-conversation-question-quote"
            title={about}
            className="assistant-question-quote"
          >
            <span className="sr-only">{t("assistant.question.quote")}</span>“{about.trim()}”
          </span>
        )}
        <AskedQuoteLines quotes={question.quotes ?? []} />
        {question.text}
      </p>
    </div>
  );
}

function ReadOnlyAnswer({ answer, sought }: { answer: ConversationAnswer; sought: boolean }) {
  const t = useT();
  const { id, conversationId, analyses, text, citations, figures, status, toolCalls } = answer;
  const cited = useMemo(() => citedBy({ citations, toolCalls }), [citations, toolCalls]);
  const callStarts = useCallStarts(cited);
  const blocks = useMemo(
    () => answerBlocks({ id, analyses, text, citations, figures, status }),
    [id, analyses, text, citations, figures, status],
  );
  const written = hasText(blocks);

  return (
    <CallStartsContext.Provider value={callStarts}>
      <ConversationIdContext.Provider value={conversationId}>
        <article
          data-testid="old-conversation-answer"
          data-answer-id={id}
          data-sought={sought || undefined}
          aria-label={t("answer.label")}
          className="assistant-answer"
        >
          {written && (
            <AnswerText
              answerId={id}
              blocks={blocks}
              figureRuns={figureRunsOfAnswer(answer, blocks)}
              label={t("answer.label")}
              streaming={false}
              regenerate={null}
              judged={null}
              onOpenTable={null}
              uncited={answer.steps?.uncitedChecks}
            />
          )}
          {status === "stopped" && (
            <p
              data-testid="old-conversation-stopped"
              className="text-small leading-[18px] text-ink-meta"
            >
              {t("answer.status.stopped")}
            </p>
          )}
          {!written && status === "failed" && (
            <p
              data-testid="old-conversation-no-answer"
              className="text-small leading-[18px] text-ink-meta"
            >
              {t("conversation.readOnly.noAnswer")}
            </p>
          )}
        </article>
      </ConversationIdContext.Provider>
    </CallStartsContext.Provider>
  );
}
