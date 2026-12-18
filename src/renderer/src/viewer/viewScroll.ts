/** Scrolls `container` so `element` is `offset` pixels below its top. */
export function scrollToElement(container: HTMLElement, element: Element, offset: number): void {
  const top =
    element.getBoundingClientRect().top -
    container.getBoundingClientRect().top +
    container.scrollTop;
  container.scrollTop = Math.max(0, top - offset);
}

/**
 * Scrolls `scroller` only as far as brings `range` into view, `clearance` pixels below its top (a
 * bar over the view's top hides what is under it): a third of the way down when it must move.
 */
export function bringIntoView(scroller: HTMLElement, range: Range, clearance: number): void {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const view = scroller.getBoundingClientRect();
  if (rect.top < view.top + clearance || rect.bottom > view.bottom) {
    scroller.scrollTop += rect.top - view.top - view.height / 3;
  }
  if (rect.left < view.left || rect.right > view.right) {
    scroller.scrollLeft += rect.left - view.left - view.width / 3;
  }
}
