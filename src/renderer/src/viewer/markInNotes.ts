import { markQuote, textNodes } from "./domQuote";

/** Marks a quote in the first note, beside the page, that has it. */
export function markInNotes(
  notes: readonly { note: HTMLElement }[],
  quote: string,
): HTMLElement[] | null {
  for (const { note } of notes) {
    const marked = markQuote(textNodes(note), quote);
    if (marked) return marked;
  }
  return null;
}
