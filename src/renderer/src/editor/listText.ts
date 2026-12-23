import { getTextBetween, type TextSerializer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { drawnMarkers } from "./numberingMarkers";

type Serializers = Record<string, TextSerializer>;

const LISTS = ["bulletList", "orderedList", "taskList"];
const isList = (node: ProseMirrorNode): boolean => LISTS.includes(node.type.name);

/** Words copied out of one item are a sentence, not a list. */
function insideOneItem(copied: ProseMirrorNode): boolean {
  let at: ProseMirrorNode | null = copied;
  while (at && at.childCount === 1 && !at.isTextblock) at = at.firstChild;
  return at?.isTextblock ?? false;
}

function markerOf(list: ProseMirrorNode, index: number, drawn: string | undefined): string {
  if (list.type.name === "taskList") return list.child(index).attrs.checked ? "[x]" : "[ ]";
  if (list.type.name === "bulletList") return "-";
  return drawn ?? `${(Number(list.attrs.start) || 1) + index}.`;
}

/**
 * `serializers` with a list as a mail in plain text has it: a line for each item, after its bullet
 * or number, nested ones further in.
 */
export function withListText(copied: ProseMirrorNode, serializers: Serializers): Serializers {
  if (insideOneItem(copied)) return serializers;
  const drawn = new Map(drawnMarkers(copied).map(({ pos, marker }) => [pos, marker]));
  const linesOf = (list: ProseMirrorNode, listPos: number): string[] => {
    const lines: string[] = [];
    list.forEach((item, offset, index) => {
      const itemPos = listPos + 1 + offset;
      const own: string[] = [];
      item.forEach((block, blockOffset) => {
        if (isList(block)) own.push(...linesOf(block, itemPos + 1 + blockOffset));
        else {
          const size = { from: 0, to: block.content.size };
          const written = serializers[block.type.name];
          const text = written
            ? written({ node: block, pos: 0, parent: item, index: 0, range: size })
            : getTextBetween(block, size, { textSerializers: serializers });
          own.push(...text.split("\n"));
        }
      });
      const marker = markerOf(list, index, drawn.get(itemPos + 1));
      const space = " ".repeat(marker.length + 1);
      lines.push(
        ...own.map((line, at) => `${at === 0 ? `${marker} ` : line ? space : ""}${line}`.trimEnd()),
      );
    });
    return lines;
  };
  const listText: TextSerializer = ({ node, pos }) => linesOf(node, pos).join("\n");
  return { ...serializers, ...Object.fromEntries(LISTS.map((name) => [name, listText])) };
}
