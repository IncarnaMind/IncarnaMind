/**
 * Markdown somebody wrote with a list item's words broken by hand: such an item's next line, set in
 * under its words, goes on in the same sentence (#5028). An AI's own lines are left as it wrote them.
 */
import { isSpaceless } from "../../shared/text";
import { ENDS, goesOnInItem } from "../../shared/wrappedLines";
import { indentOf, listMarker, startsBlock } from "./markdownLines";

const FENCE = /^\s*(?:`{3,}|~{3,})/u;
/** Two spaces or a backslash at a line's end: the author's own line break. */
const BREAK_KEPT = /(?: {2}|\\)$/u;
/** A term in bold or italics over its description. */
const ALL_EMPHASISED = /^([*_]{1,3})\S(?:.*\S)?\1$/u;

const endsItsLine = (words: string): boolean =>
  BREAK_KEPT.test(words) || ENDS.test(words) || ALL_EMPHASISED.test(words);

/** `markdown` with each list item's words on one line, where only the line's width broke them. */
export function withItemsOnOneLine(markdown: string): string {
  const read: string[] = [];
  let fenced = false;
  /** The item whose words may go on in the next line. */
  let item: { line: string; words: string; indent: number } | null = null;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    if (
      item &&
      !fenced &&
      indentOf(line) >= item.indent &&
      !startsBlock(line.trimStart()) &&
      !endsItsLine(item.words) &&
      goesOnInItem(item.line, line)
    ) {
      const own = line.trimStart();
      const joint = isSpaceless(item.words.slice(-1)) && isSpaceless(own.slice(0, 1)) ? "" : " ";
      read[read.length - 1] = `${read.at(-1)?.trimEnd()}${joint}${own}`;
      item.words = own;
      continue;
    }
    read.push(line);
    const marker = fenced ? null : listMarker(line.trimStart());
    item =
      marker && marker.first.trim() !== "" && !startsBlock(marker.first)
        ? { line, words: marker.first, indent: indentOf(line) + marker.contentIndent }
        : null;
  }
  return read.join("\n");
}
