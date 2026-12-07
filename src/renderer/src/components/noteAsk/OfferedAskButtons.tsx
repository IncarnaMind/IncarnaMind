import { type FocusEvent, Fragment, type MouseEvent, useId } from "react";
import {
  isLastingOptionKind,
  isNoteOptionAnswer,
  isRejectOptionKind,
  type NoteAskOption,
  optionAnswerId,
  optionAnswerOf,
} from "../../../../core/agents/noteAskOptions";
import type { NoteAnswer } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n";

type Translate = (key: MessageKey) => string;

/** Label for an offered ACP option: the program's own label, or the localized word for its kind. */
export function offeredOptionLabel(t: Translate, option: NoteAskOption): string {
  return option.label !== "" ? option.label : t(`ownAsk.option.${option.kind}` as MessageKey);
}

/** Default focus target among offered ACP options: `reject_once`, else `reject_always`, else first. */
export function defaultOfferedAnswer(options: readonly NoteAskOption[]): NoteAnswer {
  const rejectOnce = options.find((each) => each.kind === "reject_once");
  if (rejectOnce) return optionAnswerOf(rejectOnce.id);
  const rejectAlways = options.find((each) => each.kind === "reject_always");
  if (rejectAlways) return optionAnswerOf(rejectAlways.id);
  const first = options[0];
  return first ? optionAnswerOf(first.id) : "deny";
}

/** True when `answer` is `"deny"` or a reject offered option (`reject_once` / `reject_always`). */
export function isRejectNoteAnswer(
  answer: NoteAnswer,
  options?: readonly NoteAskOption[],
): boolean {
  if (answer === "deny") return true;
  if (!isNoteOptionAnswer(answer) || !options) return false;
  const id = optionAnswerId(answer);
  const found = options.find((each) => each.id === id);
  return found !== undefined && isRejectOptionKind(found.kind);
}

/**
 * Renders every permission option an ACP program offered in its own order (#4049), plus one short
 * warning line under a lasting option only when the program sent a warning with it.
 */
export function OfferedAskButtons({
  options,
  at,
  roving = true,
  shown,
  reachable,
  waiting,
  register,
  onFocusOption,
  onAnswer,
}: {
  options: readonly NoteAskOption[];
  at: NoteAnswer;
  roving?: boolean;
  shown: boolean;
  reachable: boolean;
  waiting: boolean;
  register?: (answer: NoteAnswer, element: HTMLButtonElement | null) => void;
  onFocusOption?: (answer: NoteAnswer, event: FocusEvent<HTMLButtonElement>) => void;
  onAnswer: (answer: NoteAnswer, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const baseId = useId();
  return (
    <>
      {options.map((option, index) => {
        const answerId = optionAnswerOf(option.id);
        const isReject = isRejectOptionKind(option.kind);
        const allowHidden = !isReject && !shown;
        const warning =
          isLastingOptionKind(option.kind) && option.warning ? option.warning : undefined;
        const warningId = warning ? `${baseId}-warn-${index}` : undefined;
        const tabIndex = roving
          ? isReject
            ? answerId === at
              ? 0
              : -1
            : reachable && shown && answerId === at
              ? 0
              : -1
          : isReject || (reachable && shown)
            ? 0
            : -1;
        return (
          <Fragment key={option.id}>
            <button
              ref={register ? (element) => register(answerId, element) : undefined}
              type="button"
              data-testid={`own-ask-option-${option.id}`}
              data-option-kind={option.kind}
              data-lasting={isLastingOptionKind(option.kind) || undefined}
              tabIndex={tabIndex}
              aria-hidden={allowHidden || undefined}
              aria-describedby={warningId}
              aria-disabled={waiting || undefined}
              onFocus={onFocusOption ? (event) => onFocusOption(answerId, event) : undefined}
              onMouseDown={(event) => {
                if (waiting) event.preventDefault();
              }}
              onClick={(event) => onAnswer(answerId, event)}
              className={`approval-button ${
                option.kind === "allow_once"
                  ? "approval-button--primary"
                  : isReject
                    ? "approval-button--ghost"
                    : ""
              }`}
            >
              {offeredOptionLabel(t, option)}
            </button>
            {warning && (
              <p
                id={warningId}
                data-testid="own-ask-option-warning"
                data-for={option.id}
                aria-hidden={allowHidden || undefined}
                className="own-ask-option-warning"
              >
                {warning}
              </p>
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** Buttons for `PlainCard`: offered ACP options when present, else Allow once and Deny. */
export function PlainAskButtons({
  options,
  answers,
  read,
  waiting,
  onAnswer,
}: {
  options?: readonly NoteAskOption[];
  answers: readonly NoteAnswer[];
  read: boolean;
  waiting: boolean;
  onAnswer: (answer: NoteAnswer, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  if (options && options.length > 0) {
    return (
      <OfferedAskButtons
        options={options}
        at={defaultOfferedAnswer(options)}
        roving={false}
        shown={read}
        reachable={read}
        waiting={waiting}
        onAnswer={onAnswer}
      />
    );
  }
  return (
    <>
      {(["once", "deny"] as const)
        .filter((kind) => answers.includes(kind))
        .map((kind) => (
          <button
            key={kind}
            type="button"
            data-testid={`own-ask-${kind}`}
            tabIndex={kind === "deny" || read ? 0 : -1}
            aria-hidden={(kind !== "deny" && !read) || undefined}
            aria-disabled={waiting || undefined}
            onClick={(event) => onAnswer(kind, event)}
            className={`approval-button ${
              kind === "once" ? "approval-button--primary" : "approval-button--ghost"
            }`}
          >
            {t(`ownAsk.answer.${kind}`)}
          </button>
        ))}
    </>
  );
}
