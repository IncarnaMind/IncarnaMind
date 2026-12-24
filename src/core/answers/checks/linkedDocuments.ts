/**
 * The Documents saved from the web pages a sentence links to (#5152): from its own words, its
 * footnotes and the entries of the list its numbers stand for. A check is told them by name, and
 * never an address.
 */
import * as Y from "yjs";
import { numbersCited } from "../../../shared/citedNumbers";
import { addressesIn, linkedPage, pageKey } from "../../../shared/linkedPages";
import { perNote } from "../../../shared/memo";
import { recordedPages, savedFrom as savedFromIn, writtenPages } from "../../../shared/savedPages";
import { BLOCK_ID_ATTRIBUTE, FOOTNOTE_NODE, type JudgedWith } from "../../api";
import { layout, textBlocks, textBlocksOf } from "../../proposals/write";
import { entriesCited } from "./citedNumbers";
import { isInText, isRemoved, type Run } from "./inlinePieces";
import type { SelectedSentence } from "./sentences";
import { inTextBox } from "./textBox";
import { cellAround } from "./workbookCellTree";

/** What a link stands on: its words, "footnote", "[3]", or "address" for one written out. */
interface PageLink {
  on: string;
  page: string;
}

type Placed = PageLink & { from: number; to: number };

export interface LinkedDocument {
  on: string;
  documentId: string;
}

/** The Documents saved from a page, by `pageKey`. */
export type SavedFrom = (page: string) => readonly string[];

export const savedPagesOf =
  (versions: ReadonlyMap<string, string>): SavedFrom =>
  (page) =>
    savedFromIn(versions, page);

export interface NamedLink {
  on: string;
  /** The Document's name. */
  document: string;
}

export interface DrawnLinks {
  /** The Documents each sentence links to, in the sentences' order; absent where none does. */
  linked?: readonly (readonly string[])[];
}

type Line = Pick<SelectedSentence, "element" | "from" | "to" | "text">;

const LONGEST_WORDS = 80;

function linksOf(element: Y.XmlElement): Placed[] {
  const found: Placed[] = [];
  let href = "";
  let words = "";
  let from = 0;
  const add = (on: string, address: string, at: number, to: number) => {
    const page = linkedPage(address);
    if (page !== null) found.push({ on, page: pageKey(page), from: at, to });
  };
  const flush = (to: number) => {
    let at = 0;
    if (href !== "") {
      const said = words.trim();
      const named = said !== "" && addressesIn(said).length === 0;
      add(named ? said.slice(0, LONGEST_WORDS) : "address", href, from, to);
    } else
      for (const address of addressesIn(words)) {
        at = words.indexOf(address, at);
        add("address", address, from + at, from + at + address.length);
        at += address.length;
      }
    words = "";
    from = to;
  };
  for (const { node, start, size } of layout(element)) {
    if (node instanceof Y.XmlElement) {
      flush(start);
      if (node.nodeName === FOOTNOTE_NODE && !isRemoved(node))
        for (const { page } of linksOf(node))
          found.push({ on: "footnote", page, from: start, to: start + size });
      href = "";
      from = start + size;
      continue;
    }
    let at = start;
    for (const { insert, attributes } of node.toDelta() as Run[]) {
      const text = typeof insert === "string" ? insert : " ";
      const link = attributes?.link;
      const to =
        typeof link === "object" && link !== null && "href" in link ? String(link.href) : "";
      if (to !== href || !isInText(attributes)) {
        flush(at);
        href = to;
      }
      if (isInText(attributes)) words += text;
      at += text.length;
      if (!isInText(attributes)) from = at;
    }
  }
  flush(sizeOf(element));
  return found;
}

const sizeOf = (element: Y.XmlElement) => layout(element).reduce((sum, { size }) => sum + size, 0);

const linksIn = perNote((blocks) => {
  const byElement = new Map<Y.XmlElement, Placed[]>();
  const byBlock = new Map<string, Placed[]>();
  for (const { element } of textBlocks(blocks, { notes: true })) {
    const links = linksOf(element);
    if (links.length === 0) continue;
    byElement.set(element, links);
    byBlock.set(String(element.getAttribute(BLOCK_ID_ATTRIBUTE) ?? ""), links);
  }
  return { byElement, byBlock };
});

/** `row`: the whole row, for a sentence judged as one. */
function pageLinks({ element, from, to, text }: Line, row: string | null): PageLink[] {
  let root: unknown = element.parent;
  while (root instanceof Y.XmlElement) root = root.parent;
  if (!(root instanceof Y.XmlFragment)) return [];
  const { byElement, byBlock } = linksIn(root);
  if (byBlock.size === 0) return [];
  const around = row === null || inTextBox(element) ? null : cellAround(element)?.parent;
  const own =
    around instanceof Y.XmlElement
      ? textBlocksOf(around).flatMap((each) => byElement.get(each.element) ?? [])
      : (byElement.get(element) ?? []).filter((link) => link.from < to && link.to > from);
  const asked = row ?? text;
  const listed =
    numbersCited(asked).length === 0
      ? []
      : entriesCited(root, [asked]).flatMap(({ number, blockIds }) =>
          blockIds
            .flatMap((id) => byBlock.get(id) ?? [])
            .map(({ page }) => ({ on: `[${number}]`, page })),
        );
  const links = new Map(
    [...own, ...listed].map(({ on, page }) => [`${on}\n${page}`, { on, page }] as const),
  );
  return [...links.values()];
}

/** The Documents a sentence's links stand for, each link with its own. */
export function linkedDocuments(
  line: Line,
  row: string | null,
  savedFrom: SavedFrom | undefined,
): { links?: LinkedDocument[] } {
  if (!savedFrom) return {};
  const links = pageLinks(line, row).flatMap(({ on, page }) =>
    savedFrom(page).map((documentId) => ({ on, documentId })),
  );
  return links.length > 0 ? { links } : {};
}

/** What the sentences of a task are told of their links: those to Documents the check may read. */
export function linksTold(
  contexts: readonly { links?: LinkedDocument[] }[],
  inScope: ReadonlySet<string>,
  namesOf: ((documentIds: readonly string[]) => ReadonlyMap<string, string>) | undefined,
) {
  const told = contexts.map(({ links = [] }) =>
    links.filter(({ documentId }) => inScope.has(documentId)),
  );
  const ids = told.map((links) => [...new Set(links.map(({ documentId }) => documentId))]);
  const linked = new Set(ids.flat());
  const names = linked.size > 0 ? namesOf?.([...linked]) : undefined;
  return {
    of(index: number): { links?: NamedLink[] } {
      const links = (told[index] ?? []).flatMap(({ on, documentId }) => {
        const document = names?.get(documentId);
        return document === undefined ? [] : [{ on, document }];
      });
      return links.length > 0 ? { links } : {};
    },
    drawn: linked.size > 0 ? { linked: ids } : {},
  };
}

/**
 * `line` as its result's mark tells it, which stands on text alone: with the footnotes after it,
 * and without one it opens with.
 */
function asMarked(line: Line): Line {
  let { from, to } = line;
  for (const { node, start, size } of layout(line.element)) {
    if (node instanceof Y.XmlText) continue;
    if (start === from) from += size;
    if (start === to) to += size;
  }
  return { ...line, from, to };
}

const pagesOf = (line: Line, row: string | null): string[] =>
  [...new Set(pageLinks(asMarked(line), row).map(({ page }) => page))].sort();

/** What a result was judged with of the pages its sentence links to: which Documents they were. */
export function linksGiven(line: Line, row: string | null, savedFrom: SavedFrom): JudgedWith {
  const pages = pagesOf(line, row);
  return pages.length === 0
    ? {}
    : { links: writtenPages(pages.map((page) => [page, savedFrom(page)])) };
}

/**
 * `linksGiven` as it is now, for a result that recorded one: another where the pages differ, both
 * from the sentence's own and from its row's, as a result doesn't say which it was judged as.
 */
export function linksNow(
  recorded: JudgedWith | undefined,
  line: Line,
  row: () => string | null,
): JudgedWith {
  if (recorded?.links === undefined) return {};
  const known = new Set(recordedPages(recorded.links).map(([page]) => page));
  const isSame = (pages: readonly string[]) =>
    pages.length === known.size && pages.every((page) => known.has(page));
  const stands = isSame(pagesOf(line, null)) || isSame(pagesOf(line, row()));
  return { links: stands ? recorded.links : "other" };
}
