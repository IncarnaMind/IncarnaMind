/** A check card's quotes scroll on their own only while this much of the first one shows (#4956). */
const QUOTE_LINES = 3;
/** The rules and the room that set the quotes off from the card while they scroll (styles.css). */
const SCROLL_FRAME = 18;

export interface CardRoom {
  /** What the card's top and foot leave of its tallest height, in px, as every length here. */
  room: number;
  /** The whole height of the part between them. */
  content: number;
  /** Where in that part the first quote starts, and how tall it is; null with no quote. */
  quote: { top: number; height: number } | null;
  lineHeight: number;
}

/** Whether the card scrolls whole: its room can't hold a few lines of the first quote. */
export function scrollsWhole({ room, content, quote, lineHeight }: CardRoom): boolean {
  if (content <= room) return false;
  const lines = QUOTE_LINES * lineHeight;
  const needed = quote ? quote.top + Math.min(quote.height, lines) : Math.min(content, lines);
  return room < needed + SCROLL_FRAME;
}

const px = (value: string): number => Number.parseFloat(value) || 0;

/** How far `element` is below the top of `card`, wherever either is scrolled to. */
function topIn(card: HTMLElement, element: HTMLElement): number {
  let top = 0;
  for (let each: HTMLElement | null = element; each && each !== card; ) {
    top += each.offsetTop;
    each = each.offsetParent instanceof HTMLElement ? each.offsetParent : null;
  }
  return top;
}

export function measureCardRoom(card: HTMLElement, area: HTMLElement): CardRoom | null {
  const style = getComputedStyle(card);
  const tallest = px(style.maxHeight);
  if (tallest === 0) return null;
  const inArea = getComputedStyle(area);
  const others = [...card.children].filter(
    (each): each is HTMLElement =>
      each instanceof HTMLElement && each !== area && each.offsetHeight > 0,
  );
  const frameTop = px(inArea.paddingTop) + px(inArea.borderTopWidth);
  const quote = area.querySelector<HTMLElement>(".citation-card-wash");
  return {
    room:
      tallest -
      px(style.paddingTop) -
      px(style.paddingBottom) -
      others.reduce((sum, each) => sum + each.offsetHeight + px(style.rowGap), 0),
    content: area.scrollHeight - px(inArea.paddingTop) - px(inArea.paddingBottom),
    quote: quote && {
      top: topIn(card, quote) - topIn(card, area) - frameTop,
      height: quote.offsetHeight,
    },
    lineHeight: px(quote ? getComputedStyle(quote).lineHeight : inArea.lineHeight),
  };
}
