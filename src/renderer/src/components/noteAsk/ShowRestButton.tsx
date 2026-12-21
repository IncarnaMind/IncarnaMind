import {
  type FocusEvent,
  type MouseEvent,
  type RefObject,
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
import { BODY_FADE } from "./ownAskBodyLayout";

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

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * True when an unread command has more text or clipped lines to reveal, so "Show the rest"
 * should stand in Allow's place rather than flashing on a short one-line command (#3942).
 */
export function commandNeedsMore(
  card: HTMLElement | null,
  body: HTMLElement | null,
  shownBox: HTMLElement | null,
  cutBelow: boolean,
  seenShown: boolean,
): boolean {
  if (!shownBox) return false;
  if (cutBelow || !seenShown) return true;
  if (shownBox.scrollHeight > shownBox.clientHeight + 1) return true;
  const sRect = shownBox.getBoundingClientRect();
  if (sRect.height < 1) return false;
  if (body && body.scrollHeight > body.clientHeight + 1) {
    const bRect = body.getBoundingClientRect();
    const bTop = bRect.top + body.clientTop + (body.scrollTop > 1 ? BODY_FADE : 0);
    const bBottom =
      bRect.top +
      body.clientTop +
      body.clientHeight -
      (body.scrollTop + body.clientHeight < body.scrollHeight - 1 ? BODY_FADE : 0);
    if (sRect.top < bTop - 1 || sRect.bottom > bBottom + 1) return true;
  }
  const outer = card ? scrollerOf(card) : null;
  if (!outer) return false;
  const oRect = outer.getBoundingClientRect();
  const topClear =
    Math.max(oRect.top + outer.clientTop, 0) +
    (getComputedStyle(outer).maskImage !== "none" ? 20 : 0);
  const bottomClear = Math.min(
    oRect.top + outer.clientTop + outer.clientHeight,
    window.innerHeight,
  );
  return sRect.top < topClear - 1 || sRect.bottom > bottomClear + 1;
}

/**
 * Scrolls the command box to its end, and the card's body and outer scroll box so the command's
 * end and the answers show together without bypassing the painted-read check (#3942).
 */
export function scrollCommandToEnd(
  card: HTMLElement | null,
  body: HTMLElement | null,
  shownBox: HTMLElement | null,
  actions: HTMLElement | null,
  afterScroll: () => void,
) {
  if (shownBox && shownBox.scrollHeight > shownBox.clientHeight + 1) {
    shownBox.scrollTop = shownBox.scrollHeight;
  }
  if (body && shownBox && body.scrollHeight > body.clientHeight + 1) {
    const bRect = body.getBoundingClientRect();
    const sRect = shownBox.getBoundingClientRect();
    const bodyTop = bRect.top + body.clientTop;
    const bodyBottom = bodyTop + body.clientHeight;
    const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
    if (sRect.bottom > bodyBottom - 1) {
      const next = Math.min(maxScroll, body.scrollTop + Math.ceil(sRect.bottom - bodyBottom));
      body.scrollTop = next < maxScroll - 1 ? Math.min(maxScroll, next + BODY_FADE) : maxScroll;
    } else if (sRect.top < bodyTop + (body.scrollTop > 1 ? BODY_FADE : 0)) {
      const needTop = bodyTop + (body.scrollTop > 1 ? BODY_FADE : 0) - sRect.top;
      body.scrollTop = Math.max(0, body.scrollTop - Math.ceil(needTop));
    }
    body.dispatchEvent(new Event("scroll", { bubbles: false }));
  }
  const outer = card ? scrollerOf(card) : null;
  if (outer && shownBox && outer.scrollHeight > outer.clientHeight + 1) {
    const oRect = outer.getBoundingClientRect();
    const foot = Number.parseFloat(getComputedStyle(outer).paddingBottom) || 0;
    const topClear =
      Math.max(oRect.top + outer.clientTop, 0) +
      (getComputedStyle(outer).maskImage !== "none" ? 20 : 0);
    const edge = Math.min(oRect.top + outer.clientTop + outer.clientHeight, window.innerHeight);
    const bottom = Math.min(edge, oRect.top + outer.clientTop + outer.clientHeight - foot);
    const fade = card?.hasAttribute("data-more-below")
      ? Math.max(0, Math.min(BODY_FADE, Math.floor(bottom - topClear - 48)))
      : 0;
    const bottomClear = bottom - fade;
    const sRect = shownBox.getBoundingClientRect();
    if (sRect.bottom > bottomClear + 0.5) {
      const room = bottomClear - topClear;
      const delta =
        sRect.height <= room
          ? sRect.bottom - bottomClear
          : Math.min(sRect.bottom - bottomClear, Math.max(0, sRect.top - topClear));
      outer.scrollTop += Math.ceil(delta);
    } else if (sRect.top < topClear - 0.5) {
      outer.scrollTop -= Math.ceil(topClear - sRect.top);
    }
    if (actions) {
      const aRect = actions.getBoundingClientRect();
      const sAfter = shownBox.getBoundingClientRect();
      if (aRect.bottom > bottom + 0.5) {
        const want = Math.ceil(aRect.bottom - bottom);
        const slack = Math.max(0, Math.floor(sAfter.top - topClear));
        if (slack > 0) outer.scrollTop += Math.min(want, slack);
      }
    }
    outer.dispatchEvent(new Event("scroll", { bubbles: false }));
  }
  if (shownBox) shownBox.dispatchEvent(new Event("scroll", { bubbles: false }));
  afterScroll();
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
  const [waiting, setWaiting] = useState(true);
  const wait = useRef<ReturnType<typeof answersWait> | null>(null);
  wait.current ??= answersWait(setWaiting);
  const settledUnseen = useRef({ question: "", unseen: false, revealed: false });
  if (settledUnseen.current.question !== question) {
    settledUnseen.current = { question, unseen: false, revealed: false };
  }
  if (!allowShown && (!waiting || everShowRest)) settledUnseen.current.unseen = true;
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
    window.addEventListener("resize", moved);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", moved);
      wait.current?.dispose();
    };
  }, [card]);
  return waiting;
}

/**
 * Tracks whether "Show the rest" is shown for an unread command, reserves Allow's slot width so
 * Deny never moves, and hands keyboard focus cleanly to the newly revealed Allow button (#3942).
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
  onFocusAllow,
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
  onFocusAllow: (answer: NoteAnswer, button: HTMLButtonElement) => void;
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
  const keepFocus = useRef(false);
  const wasShowRest = useRef(false);
  const onFocusAllowRef = useRef(onFocusAllow);
  onFocusAllowRef.current = onFocusAllow;
  const allowButtonRef = useRef(allowButton);
  allowButtonRef.current = allowButton;

  const slotKey = useRef("");
  useLayoutEffect(() => {
    const row = toolbar.current;
    if (!row) return;
    const nextKey = `${questionId}\u0000${language}`;
    if (slotKey.current !== nextKey) {
      slotKey.current = nextKey;
      row.style.removeProperty("--own-ask-allow-slot");
    }
    if (!showRest) return;
    const width = buttonEl.current?.getBoundingClientRect().width ?? 0;
    if (width > 0) row.style.setProperty("--own-ask-allow-slot", `${Math.ceil(width)}px`);
  });

  useLayoutEffect(() => {
    const row = toolbar.current;
    return () => {
      row?.style.removeProperty("--own-ask-allow-slot");
    };
  }, [toolbar]);

  useLayoutEffect(() => {
    const revealed = wasShowRest.current && !showRest && allowShown;
    wasShowRest.current = showRest;
    if (!revealed || !keepFocus.current || !primaryAllow) return;
    keepFocus.current = false;
    const button = allowButtonRef.current();
    if (button) onFocusAllowRef.current(primaryAllow, button);
  }, [showRest, allowShown, primaryAllow]);

  return {
    ever,
    showRest,
    announced: ever && allowShown,
    buttonEl,
    setButtonRef(element: HTMLButtonElement | null) {
      buttonEl.current = element;
    },
    markFocused(focused: boolean) {
      keepFocus.current = focused;
    },
    press(event: MouseEvent<HTMLButtonElement>) {
      if (event.detail === 0 || document.activeElement === event.currentTarget) {
        keepFocus.current = true;
      }
      scrollCommandToEnd(
        card.current,
        body.current,
        shownBox.current,
        actions.current,
        afterScroll,
      );
    },
  };
}

/** Ordinary-style button standing in Allow's place until a long command is read to its end (#3942). */
export function ShowRestButton({
  buttonRef,
  tabIndex,
  onFocus,
  onBlur,
  onPress,
}: {
  buttonRef?: (element: HTMLButtonElement | null) => void;
  tabIndex: 0 | -1;
  onFocus?: (event: FocusEvent<HTMLButtonElement>) => void;
  onBlur?: (event: FocusEvent<HTMLButtonElement>) => void;
  onPress: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="own-ask-show-rest"
      tabIndex={tabIndex}
      onFocus={onFocus}
      onBlur={onBlur}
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

/** Polite live region announcing when Allow takes the place of "Show the rest" (#3942). */
export function AllowReadyAnnouncement({
  announced,
  allowLabel,
}: {
  announced: boolean;
  allowLabel: string;
}) {
  const t = useT();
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
