import {
  type FocusEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  useId,
  useRef,
  useState,
} from "react";
import {
  isLastingOptionKind,
  isNoteOptionAnswer,
  isRejectOptionKind,
  type NoteAskOption,
  optionAnswerId,
  optionAnswerOf,
  plainAllowOnceOption,
} from "../../../../core/agents/noteAskOptions";
import type { NoteAnswer } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n";

type Translate = ReturnType<typeof useT>;

/** Label for an offered ACP option: the program's own label, or the localized word for its kind. */
export function offeredOptionLabel(t: Translate, option: NoteAskOption): string {
  return option.label !== "" ? option.label : t(`ownAsk.option.${option.kind}` as MessageKey);
}

/**
 * Default focus target among offered ACP options: `reject_once`, else plain `allow_once`, else
 * any `allow_once`. Never returns a lasting option (`allow_always` or `reject_always`), regardless
 * of the program's order and also when no reject option is offered (#4049).
 */
export function defaultOfferedAnswer(options: readonly NoteAskOption[]): NoteAnswer | null {
  const rejectOnce = options.find((each) => each.kind === "reject_once");
  if (rejectOnce) return optionAnswerOf(rejectOnce.id);
  const allowOnce =
    plainAllowOnceOption(options) ?? options.find((each) => each.kind === "allow_once");
  return allowOnce ? optionAnswerOf(allowOnce.id) : null;
}

/** True when at least one offered button currently owns `tabIndex={0}` in roving focus. */
export function hasTabbableOfferedButton(
  options: readonly NoteAskOption[],
  at: NoteAnswer | null,
  shown: boolean,
  reachable: boolean,
): boolean {
  if (at === null) return false;
  return options.some((option) => {
    if (optionAnswerOf(option.id) !== at) return false;
    return isRejectOptionKind(option.kind) || (reachable && shown);
  });
}

/** Returns `0` when the toolbar itself needs a neutral Tab stop (no offered button owns `tabIndex={0}`). */
export function offeredToolbarTabIndex(
  options: readonly NoteAskOption[] | null | undefined,
  drawnCount: number,
  at: NoteAnswer | null,
  shown: boolean,
  reachable: boolean,
): 0 | undefined {
  if (!options || drawnCount === 0) return undefined;
  return hasTabbableOfferedButton(options, at, shown, reachable) ? undefined : 0;
}

/** Picks the next answer in `drawn` for an arrow-key `step` (`1` or `-1`). */
export function nextRovingAnswer(
  drawn: readonly NoteAnswer[],
  at: NoteAnswer | null,
  step: 1 | -1,
): NoteAnswer | undefined {
  if (drawn.length === 0) return undefined;
  const from = at !== null ? drawn.indexOf(at) : -1;
  return from >= 0
    ? drawn[(from + step + drawn.length) % drawn.length]
    : drawn[step > 0 ? 0 : drawn.length - 1];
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
 * Renders every permission option an ACP program offered in its own order (#4049):
 * - Only the plain `allow_once` option carries the primary button style.
 * - Every lasting option shows one plain-words line describing its measured scope and storage.
 * - Any warning the program sent with an option is shown too.
 */
export function OfferedAskButtons({
  options,
  agent,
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
  agent: string;
  at: NoteAnswer | null;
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
  const primaryAllowOnce = plainAllowOnceOption(options);
  return (
    <>
      {options.map((option, index) => {
        const answerId = optionAnswerOf(option.id);
        const isReject = isRejectOptionKind(option.kind);
        const isLasting = isLastingOptionKind(option.kind);
        const allowHidden = !isReject && !shown;
        const scopeText = isLasting
          ? t(`ownAsk.scope.${option.scope ?? "program-settings"}` as MessageKey, { agent })
          : undefined;
        const scopeId = scopeText ? `${baseId}-scope-${index}` : undefined;
        const warning = option.warning || undefined;
        const warningId = warning ? `${baseId}-warn-${index}` : undefined;
        const describedBy = [scopeId, warningId].filter(Boolean).join(" ") || undefined;
        const tabIndex = roving
          ? isReject
            ? answerId === at
              ? 0
              : -1
            : reachable && shown && answerId === at
              ? 0
              : -1
          : !isLasting && (isReject || (reachable && shown))
            ? 0
            : -1;
        return (
          <Fragment key={option.id}>
            <button
              ref={register ? (element) => register(answerId, element) : undefined}
              type="button"
              data-testid={`own-ask-option-${option.id}`}
              data-option-kind={option.kind}
              data-lasting={isLasting || undefined}
              tabIndex={tabIndex}
              aria-hidden={allowHidden || undefined}
              aria-describedby={describedBy}
              aria-disabled={waiting || undefined}
              onFocus={onFocusOption ? (event) => onFocusOption(answerId, event) : undefined}
              onMouseDown={(event) => {
                if (waiting) event.preventDefault();
              }}
              onClick={(event) => onAnswer(answerId, event)}
              className={`approval-button ${
                option.id === primaryAllowOnce?.id
                  ? "approval-button--primary"
                  : isReject
                    ? "approval-button--ghost"
                    : ""
              }`}
            >
              {offeredOptionLabel(t, option)}
            </button>
            {scopeText && (
              <p
                id={scopeId}
                data-testid="own-ask-option-scope"
                data-for={option.id}
                aria-hidden={allowHidden || undefined}
                className="own-ask-option-warning"
              >
                {scopeText}
              </p>
            )}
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

/** Buttons for `PlainCard`: offered ACP options with roving focus (never landing on lasting), else Allow once and Deny. */
export function PlainAskButtons({
  options,
  agent,
  answers,
  read,
  waiting,
  onAnswer,
}: {
  options?: readonly NoteAskOption[];
  agent: string;
  answers: readonly NoteAnswer[];
  read: boolean;
  waiting: boolean;
  onAnswer: (answer: NoteAnswer, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const buttons = useRef(new Map<NoteAnswer, HTMLButtonElement>());
  const defaultAt = options && options.length > 0 ? defaultOfferedAnswer(options) : null;
  const [chosenAt, setAt] = useState<NoteAnswer | null>(defaultAt);
  if (options && options.length > 0) {
    const drawn: NoteAnswer[] = options
      .filter((each) => isRejectOptionKind(each.kind) || read)
      .map((each) => optionAnswerOf(each.id));
    const at = chosenAt !== null && drawn.includes(chosenAt) ? chosenAt : defaultAt;
    const move = (event: KeyboardEvent<HTMLDivElement>) => {
      const step =
        event.key === "ArrowRight" || event.key === "ArrowDown"
          ? 1
          : event.key === "ArrowLeft" || event.key === "ArrowUp"
            ? -1
            : 0;
      if (step === 0) return;
      const next = nextRovingAnswer(drawn, at, step);
      if (!next) return;
      event.preventDefault();
      setAt(next);
      buttons.current.get(next)?.focus({ preventScroll: true });
    };
    const needsToolbarTabStop =
      drawn.length > 0 && !hasTabbableOfferedButton(options, at, read, read);
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: roving keyboard wrapper inside the toolbar
      <div
        className="contents"
        tabIndex={needsToolbarTabStop ? 0 : undefined}
        onKeyDown={move}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAt(defaultAt);
        }}
      >
        <OfferedAskButtons
          options={options}
          agent={agent}
          at={at}
          roving={true}
          shown={read}
          reachable={read}
          waiting={waiting}
          register={(answerId, element) => {
            if (element) buttons.current.set(answerId, element);
            else buttons.current.delete(answerId);
          }}
          onFocusOption={(answerId) => setAt(answerId)}
          onAnswer={onAnswer}
        />
      </div>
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
