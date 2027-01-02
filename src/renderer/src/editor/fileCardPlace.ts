import type { Middleware, VirtualElement } from "@floating-ui/dom";

/** The room a card keeps from the edge of its half of the window. */
const GAP = 8;

/**
 * A file's sentence card stays inside its document pane, never covering the sidebar, another pane,
 * or the sentence it is about.
 */
export function clearOfTheSource(anchor: Element | VirtualElement): Middleware[] {
  const mark = anchor instanceof Element ? anchor : anchor.contextElement;
  const pane = mark?.closest('[data-testid="tab-group"]');
  if (!mark || !pane || mark.closest(".mind-tab-page")) return [];
  const { left, right, width } = pane.getBoundingClientRect();
  const edge = left + GAP;
  const widest = `${Math.floor(width - 2 * GAP)}px`;
  return [
    {
      name: "asWideAsItsHalf",
      fn({ elements: { floating } }) {
        if (floating.style.getPropertyValue("--card-width") === widest) return {};
        floating.style.setProperty("--card-width", widest);
        return { reset: { rects: true } };
      },
    },
    {
      name: "clearOfTheSentence",
      fn({ rects }) {
        const { reference } = rects;
        const lines = sentenceOf(mark, pane).map((each) => each.getBoundingClientRect());
        const y = Math.min(reference.y, ...lines.map((each) => each.top));
        const height =
          Math.max(reference.y + reference.height, ...lines.map((each) => each.bottom)) - y;
        if (y === reference.y && height === reference.height) return {};
        return { reset: { rects: { ...rects, reference: { ...reference, y, height } } } };
      },
    },
    {
      name: "inItsOwnHalf",
      fn({ x, rects }) {
        const maxLeft = Math.max(edge, right - GAP - rects.floating.width);
        if (x < edge) return { x: edge };
        if (x > maxLeft) return { x: maxLeft };
        return {};
      },
    },
  ];
}

const sentenceOf = (mark: Element, pane: Element): Element[] => {
  const id = mark.getAttribute("data-claim");
  return id === null ? [] : [...pane.querySelectorAll(`[data-file-check~="${CSS.escape(id)}"]`)];
};
