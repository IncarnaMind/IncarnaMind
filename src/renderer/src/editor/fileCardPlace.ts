import type { Middleware, VirtualElement } from "@floating-ui/dom";

/** The room a card keeps from the edge of its half of the window. */
const GAP = 8;

/**
 * A file's card opens to the left of its mark, over the sidebar. Where another file stands on that
 * side, such as the source it quotes, it stays in its own half, under or over its whole sentence.
 */
export function clearOfTheSource(anchor: Element | VirtualElement): Middleware[] {
  const mark = anchor instanceof Element ? anchor : anchor.contextElement;
  const pane = mark?.closest('[data-testid="tab-group"]');
  if (!mark || !pane || mark.closest(".mind-tab-page")) return [];
  const { left, width } = pane.getBoundingClientRect();
  const beside = [...document.querySelectorAll('[data-testid="tab-group"]')].some(
    (each) => each !== pane && each.getBoundingClientRect().right <= left + 1,
  );
  if (!beside) return [];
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
    { name: "inItsOwnHalf", fn: ({ x }) => (x < edge ? { x: edge } : {}) },
  ];
}

const sentenceOf = (mark: Element, pane: Element): Element[] => {
  const id = mark.getAttribute("data-claim");
  return id === null ? [] : [...pane.querySelectorAll(`[data-file-check~="${CSS.escape(id)}"]`)];
};
