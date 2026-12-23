import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  type LeftOutRange,
  MAIL_QUOTE_ATTRIBUTE,
  mailThreadIn,
  type ThreadBlock,
} from "../../../shared/mailThread";
import { INLINE_NODE } from "../../../shared/sentences";

/** A line's text as the core's check reads it: an inline node as U+FFFC, a line break as "\n". */
export const lineText = (paragraph: ProseMirrorNode): string =>
  paragraph.textBetween(0, paragraph.content.size, "\n", (leaf) =>
    leaf.type.name === "hardBreak" ? "\n" : INLINE_NODE,
  );

const threads = new WeakMap<ProseMirrorNode, ReadonlyMap<ProseMirrorNode, LeftOutRange[]>>();

/** What of each paragraph is the mail thread's below the User's draft (`mailThreadIn`), as the core reads it. */
export function mailThreadOnPage(
  doc: ProseMirrorNode,
): ReadonlyMap<ProseMirrorNode, LeftOutRange[]> {
  const known = threads.get(doc);
  if (known) return known;
  const nodes: ProseMirrorNode[] = [];
  const blocks: ThreadBlock[] = [];
  const read = (node: ProseMirrorNode, quoted: boolean, mail: boolean) => {
    node.forEach((child) => {
      if (!child.isTextblock) {
        const isQuote = child.type.name === "blockquote";
        const isMail = isQuote && Boolean(child.attrs[MAIL_QUOTE_ATTRIBUTE]);
        read(child, quoted || isQuote, mail || isMail);
        return;
      }
      const heading = child.type.name === "heading";
      if (!heading && child.type.name !== "paragraph") return;
      nodes.push(child);
      blocks.push({ text: lineText(child), heading, quoted, mail });
    });
  };
  read(doc, false, false);
  const thread = new Map(
    [...mailThreadIn(blocks)].flatMap(([at, ranges]) => {
      const node = nodes[at];
      return node ? [[node, ranges] as const] : [];
    }),
  );
  threads.set(doc, thread);
  return thread;
}
