import { Extension } from "@tiptap/core";
import { Fragment, type Mark, Slice } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { FENCE_LINE, markdownToBlocks } from "../../../core/answers/markdown";
import { withItemsOnOneLine } from "../../../core/answers/wrappedItems";
import { tableStart } from "../../../shared/markdownTables";
import { stopUndoCapturing } from "./blockCommands";
import { inlineMarkdownSlice } from "./markdownPasteInline";

export { inlineMarkdownSlice };

import { paragraphsOf } from "./signatureLines";
import { titlePaste } from "./titleLine";
import { withoutWraps } from "./wrappedPaste";

const HEADING = /^ {0,3}(#{1,6})[ \t]+\S/;
const BOLD_IN_LIST = /^\s*(?:[-*+]|\d{1,3}[.)])[ \t]+.*(?:\*\*[^*\s][^*]*\*\*|__[^_\s][^_]*__)/;

/** A heading line; with a single "#", which starts a comment in code too, only over an empty line. */
const isHeading = (line: string, next: string | undefined): boolean => {
  const marks = HEADING.exec(line)?.[1];
  return marks !== undefined && (marks !== "#" || (next ?? "").trim() === "");
};

/**
 * Whether plain text was written as Markdown, by a sign hard to write by chance: a heading line, a
 * table with its rule row, a code fence, or bold in a list. A dollar sign or a star alone is not one.
 */
export function isMarkdown(text: string): boolean {
  const lines = text.split("\n");
  return lines.some(
    (line, at) =>
      isHeading(line, lines[at + 1]) ||
      BOLD_IN_LIST.test(line) ||
      FENCE_LINE.test(line) ||
      tableStart(lines, at) !== null,
  );
}

/** A link's address kept at the end of the text, as a chat page's Copy button writes them: `[1]: https://… "Title"`. */
const ADDRESS =
  /^ {0,3}\[([^\]\n]+)\]:[ \t]+<?(https?:\/\/[^\s>]+)>?(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*$/;

/** `[words][1]` as a link to its address, and `[citation:1]` as "[1]"; an address no words use stays. */
function withLinks(text: string): string {
  const lines = text.split("\n");
  const addresses = new Map<string, string>();
  for (const line of lines) {
    const [, id, address] = ADDRESS.exec(line) ?? [];
    if (id !== undefined && address !== undefined) addresses.set(id.toLowerCase(), address);
  }
  const used = new Set<string>();
  let fenced = false;
  const linked = lines.map((line) => {
    if (FENCE_LINE.test(line)) fenced = !fenced;
    if (fenced || ADDRESS.test(line)) return line;
    return line
      .replace(/\[citation:(\d{1,3})\]/gi, "[$1]")
      .replace(/\[([^\][\n]+)\]\[([^\][\n]+)\]/g, (whole, words: string, id: string) => {
        const address = addresses.get(id.toLowerCase());
        if (address === undefined) return whole;
        used.add(id.toLowerCase());
        return `[${words}](${address.replaceAll("(", "%28").replaceAll(")", "%29")})`;
      });
  });
  return linked
    .filter((line) => !used.has(ADDRESS.exec(line)?.[1]?.toLowerCase() ?? ""))
    .join("\n");
}

/** Markdown text as Blocks of the editor; null for text that isn't Markdown. */
export function markdownSlice(state: EditorState, text: string): Slice | null {
  const plain = text.replace(/\r\n?/g, "\n");
  if (!isMarkdown(plain)) return null;
  const blocks = markdownToBlocks(withItemsOnOneLine(withLinks(plain))).map((block) =>
    state.schema.nodeFromJSON(block),
  );
  return Slice.maxOpen(Fragment.from(blocks), true);
}

/** Paragraphs of plain text, each given as its lines. */
const linesSlice = (
  state: EditorState,
  paragraphs: readonly (readonly string[])[],
  marks: readonly Mark[] = [],
): Slice => {
  const { paragraph, hardBreak } = state.schema.nodes;
  if (!paragraph || !hardBreak) return Slice.empty;
  return Slice.maxOpen(
    Fragment.from(
      paragraphs.map((lines) =>
        paragraph.create(
          null,
          lines.flatMap((line, at) => [
            ...(at > 0 ? [hardBreak.create()] : []),
            ...(line ? [state.schema.text(line, marks)] : []),
          ]),
        ),
      ),
    ),
    true,
  );
};

const linesOf = (text: string): string[][] =>
  text
    .split(/(?:\r\n?|\n)+/)
    .filter((line, at) => at === 0 || line !== "")
    .map((line) => [line]);

/**
 * Markdown pasted as plain text, the only form some Copy buttons give, becomes the text it
 * describes. One Undo gives back what was on the clipboard. Any other plain text arrives with its
 * wrapped lines whole, and a signature or an address in one paragraph. Paste as plain text changes
 * nothing.
 */
export const MarkdownPaste = Extension.create({
  name: "markdownPaste",
  // Before the title line, which takes a paste of one line for itself.
  priority: 110,

  addProseMirrorPlugins() {
    let raw: string | null = null;
    return [
      new Plugin({
        key: new PluginKey("markdownPaste"),
        props: {
          clipboardTextParser(text, context, plain, view) {
            raw = null;
            // Null leaves the text to the editor's own reading; its type doesn't say so.
            if (
              plain ||
              context.parent.type.spec.code ||
              context.marks().some((mark) => mark.type.name === "code")
            ) {
              return null as unknown as Slice;
            }
            const slice = markdownSlice(view.state, text);
            if (slice) {
              raw = text;
              return slice;
            }
            const paragraphs = paragraphsOf(withoutWraps(text));
            const inline = inlineMarkdownSlice(view.state, paragraphs, context.marks());
            if (inline) {
              raw = text;
              return inline;
            }
            return linesSlice(view.state, paragraphs, context.marks());
          },
          handlePaste(view, event, slice) {
            const text = raw;
            raw = null;
            // A drop is read as text too, and leaves its own behind; multi-cell selection belongs to the table paste handler.
            if (
              text === null ||
              view.state.selection instanceof CellSelection ||
              event.clipboardData?.getData("text/plain") !== text
            ) {
              return false;
            }
            const prepared = titlePaste(view.state, slice);
            stopUndoCapturing(view.state);
            if (prepared && !prepared.inserted) view.dispatch(prepared.transaction);
            const { from } = view.state.selection;
            const pasted = view.state.tr.replaceSelection(linesSlice(view.state, linesOf(text)));
            view.dispatch(pasted.setMeta("paste", true).setMeta("uiEvent", "paste"));
            stopUndoCapturing(view.state);
            const { state } = view;
            const start = Selection.near(
              state.doc.resolve(Math.min(from, state.selection.to)),
              1,
            ).from;
            const written = state.tr
              .setSelection(TextSelection.create(state.doc, start, state.selection.to))
              .replaceSelection(slice)
              .scrollIntoView();
            view.dispatch(written.setMeta("paste", true).setMeta("uiEvent", "paste"));
            stopUndoCapturing(view.state);
            return true;
          },
        },
      }),
    ];
  },
});
