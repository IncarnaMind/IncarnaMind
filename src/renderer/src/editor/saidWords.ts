/** A Note's words as its page shows them (#5040): a raised 2 after 10 reads "10²", never "102". */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { SUBSCRIPT_MARK, SUPERSCRIPT_MARK } from "../../../core/api";
import { readRaised, verticalIn } from "../../../core/raisedDigits";
import { askedWith } from "../../../shared/raisedWords";

const verticalOf = (node: ProseMirrorNode) =>
  verticalIn(Object.fromEntries(node.marks.map((mark) => [mark.type.name, true])));

export const saidRun = (node: ProseMirrorNode): string =>
  readRaised(node.text ?? "", verticalOf(node));

/** Reads a stretch of the block at `pos`, its text and where it starts; null where nothing is raised. */
export function raisedReader(
  block: ProseMirrorNode,
  pos: number,
): ((text: string, from: number) => string) | null {
  const raised: { from: number; to: number; vertical: ReturnType<typeof verticalIn> }[] = [];
  block.descendants((node, offset) => {
    if (!node.isText) return;
    const vertical = verticalOf(node);
    const from = pos + 1 + offset;
    if (vertical) raised.push({ from, to: from + node.nodeSize, vertical });
  });
  if (raised.length === 0) return null;
  return (text, from) =>
    raised.reduce((said, run) => {
      const start = Math.max(run.from - from, 0);
      const end = Math.min(run.to - from, text.length);
      return start < end
        ? said.slice(0, start) + readRaised(said.slice(start, end), run.vertical) + said.slice(end)
        : said;
    }, text);
}

/**
 * `text` as its page shows it, each character at its place in `starts`: a footnote among them is one
 * character of the text and many places of the document. Nothing where no digit is raised.
 */
export function saidAt(
  block: ProseMirrorNode,
  pos: number,
  text: string,
  starts: readonly number[],
) {
  const read = raisedReader(block, pos);
  return read === null
    ? {}
    : { said: starts.map((from, at) => read(text.charAt(at), from)).join("") };
}

/** Words written over others are as they were written: in place of a raised 2, "3" isn't raised. */
export function asWritten(tr: Transaction, from: number, to: number): void {
  const { marks } = tr.doc.type.schema;
  for (const mark of [marks[SUPERSCRIPT_MARK], marks[SUBSCRIPT_MARK]]) {
    if (mark) tr.removeMark(from, to, mark);
  }
}

/** A sentence's words as a result is compared with them: its text, and its raised digits as such. */
export const wordsNow = ({ text, said }: { text: string; said?: string }) => askedWith(text, said);

/** A result's sentence as the page shows it. */
export const saidOf = ({ sentence }: { sentence: { text: string; said?: string } }): string =>
  sentence.said ?? sentence.text;
