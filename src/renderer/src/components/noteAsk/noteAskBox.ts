/**
 * The Note's input box as it is drawn on `page` (#3759): grown over the Note's foot while the
 * conversation, or a question of the AI's, opens upward from it, the folded input otherwise. What
 * stands over the Note's foot ends at its top; in the window's column it is not on the page.
 */
export const drawnNoteAskBox = (page: ParentNode): HTMLElement | null =>
  page.querySelector<HTMLElement>(".note-ask > .note-ask-box");

/**
 * Where the Note's foot starts on `page` when the input isn't shown there: the pill or the line in
 * its place, or a meeting's control. `page`'s own bottom with none.
 */
export function noteFootTop(page: Element): number {
  const { bottom } = page.getBoundingClientRect();
  const foot = page
    .querySelector(".note-ask-foot > .note-foot-ask, .note-ask-foot .meeting-foot-stack")
    ?.getBoundingClientRect();
  return foot && foot.height > 0 ? Math.min(bottom, foot.top) : bottom;
}

/** The Note's own scroller on the page `element` is on, which the box grows over upward. */
export const noteScrollerOf = (element: Element): HTMLElement | null =>
  element.closest(".mind-tab-page")?.querySelector<HTMLElement>(".mind-scroller") ?? null;

/** Reads `element`'s offsetHeight once and watches it via ResizeObserver instead of reading on every render. */
export function observeFootHeight(
  element: HTMLElement,
  onHeight: (height: number) => void,
): () => void {
  const read = () => onHeight(element.offsetHeight);
  read();
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(read);
  observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Calls `changed` whenever the box `drawnNoteAskBox` finds on `page` changes size, when one comes
 * onto the page, leaves it or is replaced, as the conversation moves to the window's column and
 * back, and when the Note's end has made room for it. Returns the stop.
 */
export function watchDrawnNoteAskBox(page: ParentNode, changed: () => void): () => void {
  const foot = page.querySelector(".note-ask-foot");
  if (!foot) return () => {};
  let box: HTMLElement | null = null;
  const sizes = new ResizeObserver(changed);
  const follow = () => {
    const next = drawnNoteAskBox(page);
    if (next === box) return;
    if (box) sizes.unobserve(box);
    box = next;
    // Observing calls `changed` once the box is laid out.
    if (box) sizes.observe(box);
    else changed();
  };
  const mounts = new MutationObserver(follow);
  mounts.observe(foot, { childList: true, subtree: true });
  // The Note's end makes room for the box (`--note-ask-over` on its scroller) only after the box
  // has grown: until then nothing at the Note's end can scroll above it.
  const room = new MutationObserver(changed);
  const scroller = page.querySelector(".mind-scroller");
  if (scroller) room.observe(scroller, { attributeFilter: ["style"] });
  follow();
  return () => {
    mounts.disconnect();
    room.disconnect();
    sizes.disconnect();
  };
}

/**
 * The top and foot of the letters of the Note's line drawn at `y`, or null where none is: found
 * under whatever stands over the Note there, the box grown over it included, so the answer doesn't
 * change with how far the box has grown (#3988).
 */
export function noteLineAt(note: HTMLElement, x: number, y: number): DOMRect | null {
  const under = document
    .elementsFromPoint(x, y)
    .find((each) => each !== note && note.contains(each));
  if (!under) return null;
  const across = (rect: DOMRect) => rect.top <= y && y < rect.bottom;
  // Only into what reaches `y`: a long Note's other blocks are never read.
  const texts = document.createTreeWalker(under, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      const rect = node.getBoundingClientRect();
      return rect.height === 0 || across(rect) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
    },
  });
  const range = document.createRange();
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    range.selectNodeContents(text);
    const line = [...range.getClientRects()].find((each) => each.height > 0 && across(each));
    if (line) return line;
  }
  return null;
}
