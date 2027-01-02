import {
  type FocusEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  isRejectOptionKind,
  type NoteAskOption,
  optionAnswerOf,
  plainAllowOnceOption,
} from "../../../../core/agents/noteAskOptions";
import type { NoteAnswer } from "../../../../core/api";
import { useT } from "../../i18n";
import { ALLOW_REVEAL_WAIT_MS, ANSWERS_WAIT_MS, answersPlace, answersWait } from "./answersWait";
import { commandNeedsMore, scrollCommandToEnd } from "./showRestScroll";

export { commandNeedsMore, scrollCommandToEnd };

/** Roving-focus sentinel for the "Show the rest" button that stands in Allow's place (#3942). */
export const SHOW_REST_ANSWER = "__show-rest__" as const;
export type ToolbarFocusTarget = NoteAnswer | typeof SHOW_REST_ANSWER;

/** The Allow option whose place "Show the rest" takes on an offered-options card. */
export function primaryAllowOptionOf(
  options: readonly NoteAskOption[] | null | undefined,
): NoteAskOption | null {
  if (!options || options.length === 0) return null;
  return (
    plainAllowOnceOption(options) ?? options.find((each) => !isRejectOptionKind(each.kind)) ?? null
  );
}

/** The Allow answer whose place "Show the rest" takes on any ask card. */
export function primaryAllowAnswerOf(
  options: readonly NoteAskOption[] | null | undefined,
  answers: readonly NoteAnswer[],
): NoteAnswer | null {
  const opt = primaryAllowOptionOf(options);
  if (opt) return optionAnswerOf(opt.id);
  if (answers.includes("once")) return "once";
  return answers.find((each) => each !== "deny") ?? null;
}

/**
 * Whether a card's answers take no press yet (`answersWait`), watched after each change of the
 * card and as it or the window changes size. When Allow unlocks from an unread command (after
 * "Show the rest" or manual scroll), holds for `ALLOW_REVEAL_WAIT_MS` (500 ms) (#3942).
 */
export function useAnswersWait(
  question: string,
  card: RefObject<HTMLElement | null>,
  toolbar: RefObject<HTMLElement | null>,
  allowShown = true,
  everShowRest = false,
) {
  // Just come into view, or drawn anywhere new on it, its answers take no press, nor the focus a
  // press gives: one meant for what was there before never answers.
  const [waiting, setWaiting] = useState(true);
  const wait = useRef<ReturnType<typeof answersWait> | null>(null);
  wait.current ??= answersWait(setWaiting);
  const settledUnseen = useRef({ question: "", unseen: false, revealed: false });
  if (settledUnseen.current.question !== question) {
    settledUnseen.current = { question, unseen: false, revealed: false };
  }
  if (!allowShown && (!waiting || everShowRest)) {
    settledUnseen.current.unseen = true;
    settledUnseen.current.revealed = false;
  }
  const revealingNow =
    settledUnseen.current.unseen && allowShown && !settledUnseen.current.revealed;
  const watch = useRef(() => {});
  watch.current = () => {
    const element = card.current;
    const row = toolbar.current;
    if (element && row) {
      const revealing = settledUnseen.current.unseen && allowShown;
      const duration =
        revealing && !settledUnseen.current.revealed ? ALLOW_REVEAL_WAIT_MS : ANSWERS_WAIT_MS;
      if (revealing) settledUnseen.current.revealed = true;
      wait.current?.seen(
        answersPlace(`${question}\u0000${revealing ? 1 : 0}`, element, row.children),
        duration,
      );
    }
  };
  useLayoutEffect(() => watch.current());
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const moved = () => watch.current();
    const observer = new ResizeObserver(moved);
    observer.observe(element);
    // A zoom changes no size the card measures in, only how large it is drawn.
    window.addEventListener("resize", moved);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", moved);
      wait.current?.dispose();
    };
  }, [card]);
  return waiting || revealingNow;
}

/** The first press of a multi-click: a repeat press acts only where the first press landed (#3942). */
export function useFirstPress() {
  const firstPress = useRef<EventTarget | null>(null);
  useEffect(() => {
    const pressed = (event: globalThis.MouseEvent) => {
      if (event.detail <= 1) firstPress.current = event.target;
    };
    document.addEventListener("mousedown", pressed, true);
    return () => document.removeEventListener("mousedown", pressed, true);
  }, []);
  return (event: MouseEvent<HTMLElement>) => {
    const first = firstPress.current;
    return event.detail > 1 && !(first instanceof Node && event.currentTarget.contains(first));
  };
}

function focusCommandBox(box: HTMLElement | null) {
  if (!box) return;
  box.dataset.focusWithoutScroll = "1";
  try {
    box.focus({ preventScroll: true });
  } finally {
    delete box.dataset.focusWithoutScroll;
  }
}

/**
 * Tracks whether "Show the rest" is shown for an unread command, reserves Allow's slot width so
 * Deny never moves, and moves focus to the command box when pressed by keyboard or when the button
 * leaves while focused (#3942).
 */
export function useShowRest({
  questionId,
  language,
  command,
  allowShown,
  needsMore,
  primaryAllow,
  card,
  body,
  shownBox,
  actions,
  toolbar,
  allowButton,
  afterScroll,
}: {
  questionId: string;
  language: string;
  command: boolean;
  allowShown: boolean;
  needsMore: boolean;
  primaryAllow: NoteAnswer | null;
  card: RefObject<HTMLElement | null>;
  body: RefObject<HTMLElement | null>;
  shownBox: RefObject<HTMLElement | null>;
  actions: RefObject<HTMLElement | null>;
  toolbar: RefObject<HTMLElement | null>;
  allowButton: () => HTMLButtonElement | undefined;
  afterScroll: () => void;
}) {
  const [latched, setLatched] = useState({ questionId: "", ever: false });
  const ever =
    (latched.questionId === questionId && latched.ever) ||
    (command && !allowShown && primaryAllow !== null && needsMore);
  useLayoutEffect(() => {
    if (ever && (latched.questionId !== questionId || !latched.ever)) {
      setLatched({ questionId, ever: true });
    }
  }, [ever, latched.questionId, latched.ever, questionId]);

  const showRest = command && !allowShown && primaryAllow !== null && ever;
  const buttonEl = useRef<HTMLButtonElement | null>(null);
  const buttonFocused = useRef(false);
  const buttonListeners = useRef<(() => void) | null>(null);
  const prevShowRest = useRef({ questionId: "", showRest: false });
  const allowButtonRef = useRef(allowButton);
  allowButtonRef.current = allowButton;

  useLayoutEffect(() => {
    const prev = prevShowRest.current;
    prevShowRest.current = { questionId, showRest };
    if (prev.questionId !== questionId) {
      buttonFocused.current = false;
      return;
    }
    if (prev.showRest && !showRest && buttonFocused.current) {
      buttonFocused.current = false;
      const active = document.activeElement;
      if (
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected
      ) {
        focusCommandBox(shownBox.current);
      }
    }
  }, [questionId, showRest, shownBox]);

  useLayoutEffect(() => {
    return () => {
      buttonListeners.current?.();
      buttonListeners.current = null;
    };
  }, []);

  const slotKey = useRef("");
  useLayoutEffect(() => {
    const row = toolbar.current;
    if (!row) return;
    const nextKey = `${questionId}\u0000${language}`;
    if (slotKey.current !== nextKey) {
      slotKey.current = nextKey;
      row.style.removeProperty("--own-ask-allow-slot");
    }
    if (!showRest || row.hasAttribute("data-stacked")) return;
    const showWidth = buttonEl.current?.getBoundingClientRect().width ?? 0;
    const allowWidth = allowButtonRef.current()?.getBoundingClientRect().width ?? 0;
    const width = Math.max(showWidth, allowWidth);
    const value = `${Math.ceil(width)}px`;
    if (width > 0 && row.style.getPropertyValue("--own-ask-allow-slot") !== value)
      row.style.setProperty("--own-ask-allow-slot", value);
  });

  useLayoutEffect(() => {
    const row = toolbar.current;
    return () => {
      row?.style.removeProperty("--own-ask-allow-slot");
    };
  }, [toolbar]);

  return {
    ever,
    showRest,
    announced: ever && allowShown,
    buttonEl,
    setButtonRef(element: HTMLButtonElement | null) {
      const prev = buttonEl.current;
      if (element === prev) return;
      if (prev && document.activeElement === prev) buttonFocused.current = true;
      buttonListeners.current?.();
      buttonListeners.current = null;
      buttonEl.current = element;
      if (element) {
        if (document.activeElement === element) buttonFocused.current = true;
        const onFocus = () => {
          buttonFocused.current = true;
        };
        const onBlur = () => {
          if (element.isConnected) buttonFocused.current = false;
        };
        element.addEventListener("focus", onFocus);
        element.addEventListener("blur", onBlur);
        buttonListeners.current = () => {
          element.removeEventListener("focus", onFocus);
          element.removeEventListener("blur", onBlur);
        };
      }
    },
    press(event: MouseEvent<HTMLButtonElement>) {
      scrollCommandToEnd(
        card.current,
        body.current,
        shownBox.current,
        actions.current,
        afterScroll,
      );
      if (event.detail === 0) focusCommandBox(shownBox.current);
    },
  };
}

/** Ordinary-style button standing in Allow's place until a long command is read to its end (#3942). */
export function ShowRestButton({
  buttonRef,
  tabIndex,
  waiting,
  onFocus,
  onPress,
}: {
  buttonRef?: (element: HTMLButtonElement | null) => void;
  tabIndex: 0 | -1;
  waiting: boolean;
  onFocus?: (event: FocusEvent<HTMLButtonElement>) => void;
  onPress: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="own-ask-show-rest"
      data-allow-slot=""
      tabIndex={tabIndex}
      aria-disabled={waiting || undefined}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onFocus={onFocus}
      onKeyDown={(event) => {
        if (event.repeat && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
        }
      }}
      onClick={onPress}
      className="approval-button"
    >
      {t("ownAsk.showRest")}
    </button>
  );
}

/** Polite live region announcing once per command when Allow takes the place of "Show the rest" (#3942). */
export function AllowReadyAnnouncement({
  questionId,
  ready,
  allowLabel,
}: {
  questionId: string;
  ready: boolean;
  allowLabel: string;
}) {
  const t = useT();
  const [saidFor, setSaidFor] = useState("");
  const announced = saidFor === questionId || ready;
  useEffect(() => {
    if (ready && saidFor !== questionId) setSaidFor(questionId);
  }, [questionId, ready, saidFor]);
  return (
    <span
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="own-ask-allow-ready"
      className="sr-only"
    >
      {announced && allowLabel ? t("ownAsk.allowReady", { answer: allowLabel }) : ""}
    </span>
  );
}
