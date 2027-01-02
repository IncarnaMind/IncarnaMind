/**
 * The Note's input box as it is drawn on `page` (#3759): grown over the Note's foot while the
 * conversation, or a question of the AI's, opens upward from it, the folded input otherwise. What
 * stands over the Note's foot ends at its top; in the window's column it is not on the page.
 */
export const drawnNoteAskBox = (page: ParentNode): HTMLElement | null =>
  page.querySelector<HTMLElement>(".note-ask > .note-ask-box");

const FOOT_PARTS =
  ".note-ask-foot > .note-foot-ask, .note-ask-foot .meeting-foot-stack, .note-ask-foot .meeting-foot-over";

/**
 * Highest top among the Note's visible foot pieces (the Ask pill or line, a meeting's control and
 * Write notes button, and any status or resume card floating above it). `page`'s own bottom with none.
 */
export function noteFootTop(page: Element): number {
  let top = page.getBoundingClientRect().bottom;
  for (const part of page.querySelectorAll(FOOT_PARTS)) {
    const rect = part.getBoundingClientRect();
    if (rect.height > 0 && rect.top < top) top = rect.top;
  }
  return top;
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
  const observed = new Set<Element>();
  const sizes = new ResizeObserver(changed);
  const follow = () => {
    const next = new Set<Element>([foot]);
    const box = drawnNoteAskBox(page);
    if (box) next.add(box);
    for (const part of page.querySelectorAll(FOOT_PARTS)) next.add(part);
    let added = false;
    let removed = false;
    for (const existing of observed) {
      if (!next.has(existing)) {
        sizes.unobserve(existing);
        observed.delete(existing);
        removed = true;
      }
    }
    for (const element of next) {
      if (!observed.has(element)) {
        sizes.observe(element);
        observed.add(element);
        added = true;
      }
    }
    // Observing an element triggers ResizeObserver once laid out; notify right away when something left or nothing is observed.
    if (removed || (!added && observed.size === 0)) changed();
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
