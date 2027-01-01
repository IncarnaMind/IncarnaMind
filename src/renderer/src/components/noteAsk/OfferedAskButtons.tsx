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
import type { Language } from "../../../../core/language";
import type { MessageKey } from "../../../../shared/i18n";
import { useLanguage, useT } from "../../i18n";
import {
  primaryAllowOptionOf,
  SHOW_REST_ANSWER,
  ShowRestButton,
  type ToolbarFocusTarget,
} from "./ShowRestButton";

type Translate = ReturnType<typeof useT>;

const PLAIN_OPTION_LABELS: Readonly<Record<NoteAskOption["kind"], ReadonlySet<string>>> = {
  allow_once: new Set(["allow", "allow once"]),
  allow_always: new Set(["always allow", "allow always"]),
  reject_once: new Set(["deny", "reject", "reject once", "deny once"]),
  reject_always: new Set(["always deny", "reject always", "always reject"]),
};

/**
 * Label for an offered ACP option: the program's own label, or the localized word for its kind.
 * In Chinese, plain English answer names matching the option's kind use the Chinese kind label;
 * English stays byte-for-byte, and mismatched or richer labels stay as sent (#4872).
 */
export function offeredOptionLabel(
  t: Translate,
  option: NoteAskOption,
  language: Language = "en",
): string {
  if (option.label === "") return t(`ownAsk.option.${option.kind}` as MessageKey);
  if (
    language === "zh-CN" &&
    PLAIN_OPTION_LABELS[option.kind].has(option.label.trim().toLowerCase())
  ) {
    return t(`ownAsk.option.${option.kind}` as MessageKey);
  }
  return option.label;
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
  at: ToolbarFocusTarget | null,
  shown: boolean,
  reachable: boolean,
  showRest = false,
): boolean {
  if (at === null) return false;
  if (showRest && at === SHOW_REST_ANSWER) return true;
  return options.some((option) => {
    if (optionAnswerOf(option.id) !== at) return false;
    return isRejectOptionKind(option.kind) || (reachable && shown);
  });
}

/** Returns `0` when the toolbar itself needs a neutral Tab stop (no offered button owns `tabIndex={0}`). */
export function offeredToolbarTabIndex(
  options: readonly NoteAskOption[] | null | undefined,
  drawnCount: number,
  at: ToolbarFocusTarget | null,
  shown: boolean,
  reachable: boolean,
  showRest = false,
): 0 | undefined {
  if (!options || drawnCount === 0) return undefined;
  return hasTabbableOfferedButton(options, at, shown, reachable, showRest) ? undefined : 0;
}

/** Picks the next answer in `drawn` for an arrow-key `step` (`1` or `-1`). */
export function nextRovingAnswer<T>(
  drawn: readonly T[],
  at: T | null,
  step: 1 | -1,
): T | undefined {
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
  showRest = false,
  everShowRest = false,
  showRestRef,
  onFocusShowRest,
  onShowRest,
  register,
  onFocusOption,
  onAnswer,
}: {
  options: readonly NoteAskOption[];
  agent: string;
  at: ToolbarFocusTarget | null;
  roving?: boolean;
  shown: boolean;
  reachable: boolean;
  waiting: boolean;
  showRest?: boolean;
  everShowRest?: boolean;
  showRestRef?: (element: HTMLButtonElement | null) => void;
  onFocusShowRest?: (event: FocusEvent<HTMLButtonElement>) => void;
  onShowRest?: (event: MouseEvent<HTMLButtonElement>) => void;
  register?: (answer: NoteAnswer, element: HTMLButtonElement | null) => void;
  onFocusOption?: (answer: NoteAnswer, event: FocusEvent<HTMLButtonElement>) => void;
  onAnswer: (answer: NoteAnswer, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const baseId = useId();
  const primaryAllowOnce = plainAllowOnceOption(options);
  const allowSlotOption = primaryAllowOptionOf(options);
  return (
    <>
      {options.map((option, index) => {
        const answerId = optionAnswerOf(option.id);
        const isReject = isRejectOptionKind(option.kind);
        const isLasting = isLastingOptionKind(option.kind);
        const allowHidden = !isReject && !shown;
        const isAllowSlot = option.id === allowSlotOption?.id;
        const replaced = showRest && isAllowSlot && onShowRest !== undefined;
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
            {replaced && (
              <ShowRestButton
                buttonRef={showRestRef}
                tabIndex={roving ? (at === SHOW_REST_ANSWER ? 0 : -1) : 0}
                waiting={waiting}
                onFocus={onFocusShowRest}
                onPress={onShowRest}
              />
            )}
            <button
              ref={register ? (element) => register(answerId, element) : undefined}
              type="button"
              data-testid={`own-ask-option-${option.id}`}
              data-option-kind={option.kind}
              data-lasting={isLasting || undefined}
              data-replaced-by-show-rest={replaced || undefined}
              data-allow-slot={(!replaced && isAllowSlot && everShowRest) || undefined}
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
              {offeredOptionLabel(t, option, language)}
            </button>
            {(["scope", "warning"] as const).map((about) => {
              const text = about === "scope" ? scopeText : warning;
              return (
                text && (
                  <p
                    key={about}
                    id={about === "scope" ? scopeId : warningId}
                    data-testid={`own-ask-option-${about}`}
                    data-for={option.id}
                    aria-hidden={allowHidden || undefined}
                    className="own-ask-option-warning"
                  >
                    {text}
                  </p>
                )
              );
            })}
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
  showRest = false,
  everShowRest = false,
  showRestRef,
  onFocusShowRest,
  onShowRest,
  register,
  onAnswer,
}: {
  options?: readonly NoteAskOption[];
  agent: string;
  answers: readonly NoteAnswer[];
  read: boolean;
  waiting: boolean;
  showRest?: boolean;
  everShowRest?: boolean;
  showRestRef?: (element: HTMLButtonElement | null) => void;
  onFocusShowRest?: (event: FocusEvent<HTMLButtonElement>) => void;
  onShowRest?: (event: MouseEvent<HTMLButtonElement>) => void;
  register?: (answer: NoteAnswer, element: HTMLButtonElement | null) => void;
  onAnswer: (answer: NoteAnswer, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const buttons = useRef(new Map<NoteAnswer, HTMLButtonElement>());
  const showRestEl = useRef<HTMLButtonElement | null>(null);
  const defaultAt = options && options.length > 0 ? defaultOfferedAnswer(options) : null;
  const [chosenAt, setAt] = useState<ToolbarFocusTarget | null>(defaultAt);
  if (options && options.length > 0) {
    const allowSlotOption = primaryAllowOptionOf(options);
    const drawn: ToolbarFocusTarget[] = options.flatMap((each): ToolbarFocusTarget[] => {
      if (showRest && each.id === allowSlotOption?.id && onShowRest) return [SHOW_REST_ANSWER];
      if (isRejectOptionKind(each.kind) || read) return [optionAnswerOf(each.id)];
      return [];
    });
    const fallbackAt =
      defaultAt !== null && drawn.includes(defaultAt)
        ? defaultAt
        : drawn[0] === SHOW_REST_ANSWER
          ? SHOW_REST_ANSWER
          : defaultAt;
    const at = chosenAt !== null && drawn.includes(chosenAt) ? chosenAt : fallbackAt;
    const move = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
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
      const target = next === SHOW_REST_ANSWER ? showRestEl.current : buttons.current.get(next);
      target?.focus({ preventScroll: true });
    };
    const needsToolbarTabStop =
      drawn.length > 0 && !hasTabbableOfferedButton(options, at, read, read, showRest);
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
          showRest={showRest}
          everShowRest={everShowRest}
          showRestRef={(element) => {
            showRestEl.current = element;
            showRestRef?.(element);
          }}
          onFocusShowRest={(event) => {
            setAt(SHOW_REST_ANSWER);
            onFocusShowRest?.(event);
          }}
          onShowRest={onShowRest}
          register={(answerId, element) => {
            if (element) buttons.current.set(answerId, element);
            else buttons.current.delete(answerId);
            register?.(answerId, element);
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
        .map((kind) => {
          const replaced = showRest && kind === "once" && onShowRest !== undefined;
          return (
            <Fragment key={kind}>
              {replaced && (
                <ShowRestButton
                  buttonRef={showRestRef}
                  tabIndex={0}
                  waiting={waiting}
                  onFocus={onFocusShowRest}
                  onPress={onShowRest}
                />
              )}
              <button
                ref={register ? (element) => register(kind, element) : undefined}
                type="button"
                data-testid={`own-ask-${kind}`}
                data-replaced-by-show-rest={replaced || undefined}
                data-allow-slot={(!replaced && kind === "once" && everShowRest) || undefined}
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
            </Fragment>
          );
        })}
    </>
  );
}
