import * as Y from "yjs";
import {
  isLeftOut,
  type LeftOutRange,
  MAIL_QUOTE_ATTRIBUTE,
  mailThreadChecked,
  mailThreadIn,
} from "../../../shared/mailThread";
import { perNote } from "../../../shared/memo";
import { verificationOf } from "../../../shared/verification";
import { textBlocks } from "../../proposals/write";
import { textOf } from "./readText";
import { everySentence, keptAsView, markedSentences, type SelectedSentence } from "./sentences";

function quoteOf(element: Y.XmlElement): { quoted: boolean; mail: boolean } {
  let quoted = false;
  for (let at: unknown = element.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName !== "blockquote") continue;
    if (at.getAttribute(MAIL_QUOTE_ATTRIBUTE)) return { quoted: true, mail: true };
    quoted = true;
  }
  return { quoted, mail: false };
}

const threadOf = perNote((blocks: Y.XmlFragment): ReadonlyMap<Y.XmlElement, LeftOutRange[]> => {
  const { doc } = blocks;
  if (doc && (verificationOf(doc) !== null || mailThreadChecked(doc))) return new Map();
  const elements = textBlocks(blocks)
    .map(({ element }) => element)
    .filter(({ nodeName }) => nodeName === "paragraph" || nodeName === "heading");
  const thread = mailThreadIn(
    elements.map((element) => ({
      text: textOf(element),
      heading: element.nodeName === "heading",
      ...quoteOf(element),
    })),
  );
  return new Map(
    elements.flatMap((element, at) => {
      const ranges = thread.get(at);
      return ranges ? [[element, ranges] as const] : [];
    }),
  );
});

/** The sentences a Note's own check reads: `sentences` without those of the mail thread below its draft. */
export function withoutMailThread(
  blocks: Y.XmlFragment,
  sentences: readonly SelectedSentence[],
): readonly SelectedSentence[] {
  const thread = threadOf(blocks);
  if (thread.size === 0) return sentences;
  return sentences.filter(({ element, from }) => !isLeftOut(thread.get(element), from));
}

/** The stretches of a Block that are not of that thread. */
export function outsideMailThread(blocks: Y.XmlFragment, element: Y.XmlElement): LeftOutRange[] {
  const out: LeftOutRange[] = [];
  let from = 0;
  for (const range of [...(threadOf(blocks).get(element) ?? [])].sort((a, b) => a.from - b.from)) {
    if (range.from > from) out.push({ from, to: range.from });
    from = Math.max(from, range.to);
  }
  const to = textOf(element).length;
  return to > from ? [...out, { from, to }] : out;
}

/** The Note's own sentences a contradiction watch reads: none the User keeps as their view. */
export function sentencesToWatch(blocks: Y.XmlFragment): readonly SelectedSentence[] {
  const marks = markedSentences(blocks);
  return withoutMailThread(blocks, everySentence(blocks)).filter(
    (sentence) => !keptAsView(marks, sentence),
  );
}
