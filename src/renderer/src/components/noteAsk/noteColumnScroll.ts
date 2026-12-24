/** Marks the turns scrolled past their start, where their top fades out (styles.css). */
export const markScrolled = (element: HTMLElement) =>
  element.toggleAttribute("data-scrolled", element.scrollTop > 0);

/** Whether `element` was scrolled upward away from the end before the async `scroll` event fired (#1741). */
export const scrolledUpFrom = (element: HTMLElement, lastTop: number): boolean =>
  element.scrollHeight - element.scrollTop - element.clientHeight > 2 &&
  element.scrollTop < lastTop - 1;

/**
 * Gives the last of the turns the turns' whole height, so at their end it starts under the top
 * row (#3765): the newest request sent here once they overflow, as a chat moves a request up when
 * it is sent, rather than below the tail of the turn before it.
 */
export const roomForNewest = (element: HTMLElement) => {
  const last = element.lastElementChild as HTMLElement | null;
  const current = element.style.getPropertyValue("--newest-room");
  if (!last?.hasAttribute("data-newest")) {
    if (current !== "") element.style.removeProperty("--newest-room");
    return;
  }
  if (current !== "" && last.offsetHeight > element.clientHeight) return;
  if (current !== "") element.style.removeProperty("--newest-room");
  if (element.scrollHeight <= element.clientHeight) return;
  const style = getComputedStyle(element);
  const held = element.closest("[data-held]") !== null;
  // Its height once it has grown as far as it may: opened upward, it grows with its turns unless held.
  const most = Number.parseFloat(style.maxHeight);
  const room =
    (held || Number.isNaN(most) ? element.clientHeight : Math.max(most, element.clientHeight)) -
    Number.parseFloat(style.paddingTop) -
    Number.parseFloat(style.paddingBottom);
  element.style.setProperty("--newest-room", `${room}px`);
};

/** Where `element` is scrolled to with `turn` starting 8px under its top. */
export const scrollToTurn = (element: HTMLElement, turn: HTMLElement): number => {
  // `offsetTop` counts from the positioned panel or column around both, with its top row (#5129).
  const above = turn.offsetParent === element ? 0 : element.offsetTop;
  return Math.max(0, turn.offsetTop - above - 8);
};

export function endScroll(element: HTMLDivElement, pinnedTurnId: string | null): number {
  const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
  const running = pinnedTurnId
    ? element.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(pinnedTurnId)}"]`)
    : null;
  if (running) return Math.min(bottom, Math.max(element.scrollTop, scrollToTurn(element, running)));
  // A question's card taller than the turns' view is reached from its top, past what the AI would
  // do before its answers (#3942).
  const card = element
    .querySelector<HTMLElement>('[data-testid="own-ask-card"]')
    ?.getBoundingClientRect();
  const style = getComputedStyle(element);
  const head = Number.parseFloat(style.paddingTop);
  if (!card || card.height <= element.clientHeight - head - Number.parseFloat(style.paddingBottom))
    return bottom;
  const top =
    card.top - element.getBoundingClientRect().top - element.clientTop + element.scrollTop - head;
  return Math.min(bottom, Math.max(element.scrollTop, Math.floor(top)));
}
