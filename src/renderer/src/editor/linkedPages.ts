/** The web pages a file or a Note links to, and which of them the User hasn't added (#5152). */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Document } from "../../../core/api";
import { addressesIn, linkedPage, pageKey } from "../../../shared/linkedPages";
import type { ListedReference } from "../../../shared/referenceList";
import { signingLines } from "./signatureLines";

/** The addresses of a paragraph and the footnotes in it: those its words link to, and those written out. */
function writtenIn(block: ProseMirrorNode, from: number, to: number): string[] {
  const found: string[] = [];
  let unlinked = "";
  const readWords = () => {
    found.push(...addressesIn(unlinked));
    unlinked = "";
  };
  const read = (parent: ProseMirrorNode, start: number, inside: boolean) =>
    parent.forEach((node, offset) => {
      const at = start + offset;
      if (!inside && (at + node.nodeSize <= from || at >= to)) return;
      const href: unknown = node.marks.find((mark) => mark.type.name === "link")?.attrs.href;
      if (typeof href === "string") {
        readWords();
        found.push(href);
      } else if (node.isText) {
        const text = node.text ?? "";
        unlinked += inside ? text : text.slice(Math.max(0, from - at), to - at);
      } else {
        readWords();
        read(node, at + 1, true);
        readWords();
      }
    });
  read(block, 0, false);
  readWords();
  return found;
}

/** The lines of a paragraph, as its line breaks part them. */
function linesOf(block: ProseMirrorNode): { text: string; from: number; to: number }[] {
  const lines = [{ text: "", from: 0, to: block.content.size }];
  block.forEach((node, offset) => {
    const line = lines.at(-1);
    if (line === undefined) return;
    if (node.type.name === "hardBreak") {
      line.to = offset;
      lines.push({ text: "", from: offset + node.nodeSize, to: block.content.size });
    } else line.text += node.text ?? "";
  });
  return lines;
}

const pagesOf = (addresses: readonly string[]): string[] => {
  const pages = new Map<string, string>();
  for (const each of addresses) {
    const page = linkedPage(each);
    if (page !== null && !pages.has(pageKey(page))) pages.set(pageKey(page), page);
  }
  return [...pages.values()];
};

/**
 * The pages `root` links to, each once, in order: from its words, its footnotes and endnotes and its
 * list of sources, never from a header, a footer or a signature. `references`: the entries the
 * reference check looks up, whose own addresses are its work.
 */
export function linkedPagesOf(
  root: ProseMirrorNode,
  references: readonly ListedReference[] = [],
): string[] {
  const lookedUp = new Set(references.map((each) => each.blockId));
  const blocks: ProseMirrorNode[] = [];
  root.descendants((node) => {
    if (node.isTextblock) blocks.push(node);
    return !node.isTextblock;
  });
  const lines = blocks.flatMap((block) => linesOf(block).map((line) => ({ ...line, block })));
  const signing = signingLines(lines.map((line) => line.text));
  return pagesOf(
    lines.flatMap(({ block, from, to }, at) =>
      signing.has(at) || lookedUp.has(String(block.attrs.id)) ? [] : writtenIn(block, from, to),
    ),
  );
}

/** The pages the words from `from` to `to` link to, the footnotes among them included. */
export function linkedPagesBetween(root: ProseMirrorNode, from: number, to: number): string[] {
  const found: string[] = [];
  root.nodesBetween(from, to, (node, at) => {
    if (!node.isTextblock) return true;
    found.push(...writtenIn(node, from - at - 1, to - at - 1));
    return false;
  });
  return pagesOf(found);
}

const known = new WeakMap<readonly Document[], ReadonlySet<string>>();

/** `pages` without those a Document was saved from. */
export function pagesNotAdded(pages: readonly string[], documents: readonly Document[]): string[] {
  let added = known.get(documents);
  if (added === undefined) {
    added = new Set(
      documents.flatMap(({ web, found }) =>
        [web?.address, found?.address].flatMap((address) => (address ? [pageKey(address)] : [])),
      ),
    );
    known.set(documents, added);
  }
  const saved = added;
  return pages.filter((page) => !saved.has(pageKey(page)));
}
