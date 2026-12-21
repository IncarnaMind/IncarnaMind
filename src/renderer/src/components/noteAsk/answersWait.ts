/**
 * How long a card's answers take no press once they are drawn somewhere new (#3942, #3988): a
 * second press of a fast double-click, or one already on its way, lands where the card had
 * something else.
 */
export const ANSWERS_WAIT_MS = 400;

/**
 * How long a newly revealed Allow button takes no press after replacing "Show the rest" or
 * unlocking from an unread command (#3942): a double click or held Enter never allows unseen.
 */
export const ALLOW_REVEAL_WAIT_MS = 500;

/**
 * Holds a card's answers from taking a press for `ANSWERS_WAIT_MS` (or `duration` when longer)
 * each time where they are drawn changes, from the first time it is seen: a new ask, Details
 * opened or closed, a step the card gives up, the card resized or zoomed, or Allow taking the
 * place of "Show the rest". `onWait` hears whether they wait.
 */
export function answersWait(onWait: (waiting: boolean) => void) {
  let where: string | null = null;
  let until = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    seen(now: string, duration = ANSWERS_WAIT_MS) {
      if (now === where) return;
      where = now;
      const nowMs = Date.now();
      until = Math.max(until, nowMs + duration);
      const remaining = Math.max(duration, until - nowMs);
      clearTimeout(timer);
      onWait(true);
      timer = setTimeout(() => {
        until = 0;
        onWait(false);
      }, remaining);
    },
    /** Ends a wait under way; seen again after, anywhere, the answers wait again. */
    dispose() {
      clearTimeout(timer);
      where = null;
      until = 0;
    },
  };
}

/** Where `element` is laid out on the page, without a transform: a press scales a button. */
function placeOf(element: HTMLElement) {
  let left = 0;
  let top = 0;
  for (let at: Element | null = element; at instanceof HTMLElement; at = at.offsetParent) {
    left += at.offsetLeft;
    top += at.offsetTop;
  }
  return { left, top };
}

/**
 * Where a card's answers are drawn, as `answersWait` compares it: the ask, the zoom, the card's size
 * and each answer's place and size on the card. Scrolling the card moves none of them.
 */
export function answersPlace(ask: string, card: HTMLElement, answers: Iterable<Element>): string {
  const at = placeOf(card);
  return [
    ask,
    globalThis.devicePixelRatio,
    `${card.offsetWidth}x${card.offsetHeight}`,
    ...[...answers].flatMap((answer) => {
      if (!(answer instanceof HTMLElement)) return [];
      const each = placeOf(answer);
      return [
        `${each.left - at.left},${each.top - at.top},${answer.offsetWidth}x${answer.offsetHeight}`,
      ];
    }),
  ].join(" ");
}
