/**
 * Citations in what a Word export writes into an imported document (#105),
 * in the Mind's citation style, as the native export writes them (../citations):
 * every paragraph written and every new Block is styled in one pass, in
 * document order, so numbers and the Bibliography come out as they would in
 * a new document. Numbered makes each Citation a footnote right after the
 * word, or, when the User chose a list at the end, a `[1]` in the text; a style
 * writes each cluster (Citations side by side) in the text or as a note.
 */
import type * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import type { ResolvedCitationStyle } from "../../../shared/citationStyles";
import { isOtherNoteNode } from "../../../shared/noteCitationStyle";
import type { SourceContext } from "../../../shared/sources";
import { readWordAtom, wordFingerprint, wordSourceOf } from "../../../shared/wordFiles";
import {
  type CitationFormatRequest,
  FOOTNOTE_NODE,
  type FormattedCitations,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../../api";
import type { WordDocument } from "../../documents/formats/docxImport";
import { descendants } from "../../documents/formats/xml";
import { type Block, type Inline, NO_MARKS as PLAIN, type ReviewReading } from "../../mindText";
import { addSources, changeKey, listCitations, styleCitations } from "../citations";
import type { FigureWriting } from "../figures";
import { copiedText } from "./atoms";
import { currentTokens, special, type Token } from "./paragraph";

/** Something the export writes: a paragraph's text, or a new Block's. */
export interface Written {
  tokens?: Token[];
  blocks?: Block[];
  /** True when `tokens` are the body of an edited imported footnote. */
  inNote?: boolean;
}

export interface CitationOptions {
  style: ResolvedCitationStyle;
  /** Whether a Numbered Mind shows its Bibliography. */
  bibliography: boolean;
  /** Citations as `[1]` and a list at the end, instead of footnotes (#1600). */
  listed: boolean;
  heading: string;
  sources: SourceContext;
  format(request: CitationFormatRequest): Promise<FormattedCitations>;
  /** The mark after a Location whose quote wasn't found (`ExportLabels.unverified`). */
  unverified: string;
  figures: FigureWriting;
  otherNotes: boolean;
}

export const hasOtherWordNotes = (
  nodes: readonly NodeJSON[],
  base: WordDocument,
  doc?: Y.Doc | null,
): boolean =>
  nodes.some((node) => {
    if (isOtherNoteNode(node.type, node.attrs, doc)) return true;
    if (node.type === WORD_ATOM_NODE || node.type === WORD_BLOCK_NODE) {
      const atom = readWordAtom(node.attrs ?? {});
      const source = atom.source ? base.places.get(atom.source) : undefined;
      if (
        source &&
        (descendants(source, "w:footnoteReference").length > 0 ||
          descendants(source, "w:endnoteReference").length > 0)
      )
        return true;
    }
    return hasOtherWordNotes(node.content ?? [], base, doc);
  });

const isCitation = (token: Token | undefined) =>
  token?.kind === "special" && token.inline?.kind === "citation";
/** Citations a change still waiting does the same to (#107), which can be one cluster. */
const alike = (a: Token | undefined, b: Token | undefined) =>
  changeKey(a?.inline ?? undefined) === changeKey(b?.inline ?? undefined);
const isBlank = (token: Token | undefined) =>
  token?.kind === "char" && token.char !== "\n" && /^\s$/u.test(token.char);

/** Drops the spaces right before `at`, as the editor's space before a footnote's number goes in print. */
function trimBefore(tokens: Token[], at: number): number {
  let from = at;
  while (
    from > 0 &&
    tokens[from - 1]?.kind === "char" &&
    /^[ \t\u00a0]$/.test(tokens[from - 1]?.char ?? "")
  ) {
    from--;
  }
  tokens.splice(from, at - from);
  return from;
}

/** Where each cluster is: Citations with only spaces between them, as ../citations finds them. */
function clustersOf(tokens: readonly Token[]): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  for (let index = 0; index < tokens.length; ) {
    if (!isCitation(tokens[index])) {
      index++;
      continue;
    }
    let end = index + 1;
    const first = tokens[index];
    for (;;) {
      if (isCitation(tokens[end]) && alike(tokens[end], first)) {
        end++;
        continue;
      }
      let blank = end;
      while (isBlank(tokens[blank])) blank++;
      if (blank > end && isCitation(tokens[blank]) && alike(tokens[blank], first)) end = blank + 1;
      else break;
    }
    found.push({ start: index, end });
    index = end;
  }
  return found;
}

/** A paragraph's tokens as a Block the citation styles read: text, its Citations, and what isn't text marked. */
function asBlock(tokens: readonly Token[], inNote = false): Block {
  const content: Inline[] = [];
  for (const token of tokens) {
    if (token.kind === "special" && token.inline) {
      content.push(token.inline);
      continue;
    }
    const text = token.kind === "char" ? token.char : token.kind === "break" ? "\n" : "￼";
    const last = content.at(-1);
    if (last?.kind === "text") last.text += text;
    else content.push({ kind: "text", text, marks: { ...PLAIN } });
  }
  return {
    kind: "paragraph",
    content: inNote ? [{ kind: "footnote", content }] : content,
  };
}

/**
 * Writes the Citations of everything written in the Mind's style, in place,
 * and returns the Bibliography to add at the end of the document (none for a
 * Numbered Mind that doesn't show one).
 */
export async function styleWritten(
  written: readonly Written[],
  options: CitationOptions,
): Promise<Block[]> {
  const numbered = options.style.form === "numbered" && !options.listed;
  for (const each of written) {
    const { tokens } = each;
    if (!tokens || each.inNote) continue;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token?.kind === "special" && token.inline?.kind === "footnote")
        index = trimBefore(tokens, index);
      else if (numbered && isCitation(token)) index = trimBefore(tokens, index);
    }
  }

  const blocks: Block[] = written.flatMap((each) =>
    each.tokens ? [asBlock(each.tokens, each.inNote)] : (each.blocks ?? []),
  );
  let styled: Block[];
  if (numbered) {
    if (!options.bibliography) return [];
    styled = addSources(blocks, options.sources, options.heading);
    return styled.length > blocks.length ? styled.slice(blocks.length) : [];
  }
  styled = options.listed
    ? listCitations(blocks, options.sources, options.heading, options.unverified)
    : await styleCitations(
        blocks,
        options.style,
        options.format,
        options.figures,
        options.otherNotes,
      );

  let at = 0;
  for (const each of written) {
    if (!each.tokens) {
      const count = each.blocks?.length ?? 0;
      each.blocks = styled.slice(at, at + count);
      at += count;
      continue;
    }
    const block = styled[at++];
    const inlines =
      each.inNote && block?.kind === "paragraph" && block.content[0]?.kind === "footnote"
        ? block.content[0].content
        : block?.kind === "paragraph"
          ? block.content
          : [];
    const cites = inlines.filter(
      (inline): inline is Extract<Inline, { kind: "cite" }> => inline.kind === "cite",
    );
    const footnotes = each.inNote
      ? []
      : inlines.filter(
          (inline): inline is Extract<Inline, { kind: "footnote" }> => inline.kind === "footnote",
        );
    const tokens = each.tokens;
    let noteAt = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token?.kind === "special" && token.inline?.kind === "footnote") {
        const nextNote = footnotes[noteAt++];
        if (nextNote) tokens[i] = special(nextNote);
      }
    }
    const clusters = clustersOf(tokens);
    for (let index = clusters.length - 1; index >= 0; index--) {
      const cluster = clusters[index] as { start: number; end: number };
      const cite = cites[index];
      if (!cite) continue;
      tokens.splice(cluster.start, cluster.end - cluster.start, special(cite));
      if ((!each.inNote && cite.note) || cite.runs[0]?.script === "sup")
        trimBefore(tokens, cluster.start);
    }
  }
  return styled.slice(at);
}

/** Collects edited imported footnotes into `order` for citation styling and returns note helpers. */
export function prepareEditedNotes(
  doc: Y.Doc | null,
  yOf: ReadonlyMap<NodeJSON, Y.XmlElement>,
  specialOf: (node: NodeJSON) => Inline[],
  textOf: (node: NodeJSON) => string,
  reading: ReviewReading | undefined,
): {
  edited: (footnote: NodeJSON) => boolean;
  tokensOf: (content: readonly NodeJSON[]) => Token[];
  addTo: (order: Written[], paragraph: Written, include: boolean) => void;
  finish: () => void;
} {
  const edited = (footnote: NodeJSON) => {
    const id = footnote.attrs?.id;
    const source = typeof id === "string" && doc ? wordSourceOf(doc, id) : null;
    const element = yOf.get(footnote);
    return !source || !element || wordFingerprint(element) !== source.f;
  };
  const tokenize = (content: readonly NodeJSON[]) =>
    currentTokens(
      content,
      (node) => (node.type === WORD_ATOM_NODE ? [] : specialOf(node)),
      (node) => (node.type === WORD_ATOM_NODE ? copiedText(node) : textOf(node)),
      reading,
    );
  const styled = new Map<readonly NodeJSON[], Token[]>();
  const joined: { tokens: Token[]; parts: Token[][] }[] = [];
  const addTo = (order: Written[], paragraph: Written, include: boolean) => {
    const tokens = paragraph.tokens;
    if (!tokens) return;
    const parts: Token[][] = [];
    let start = 0;
    for (const [index, token] of tokens.entries()) {
      const node = token.node;
      if (!node) continue;
      const id = node.attrs?.id;
      const isImported = typeof id === "string" && doc !== null && wordSourceOf(doc, id) !== null;
      if (node.type === FOOTNOTE_NODE && isImported && edited(node) && node.content) {
        const part = tokens.slice(start, index + 1);
        parts.push(part);
        order.push({ tokens: part });
        const note = tokenize(node.content);
        styled.set(node.content, note);
        order.push({ tokens: note, inNote: true });
        start = index + 1;
      }
    }
    if (parts.length === 0) {
      if (include) order.push(paragraph);
      return;
    }
    const rest = tokens.slice(start);
    parts.push(rest);
    order.push({ tokens: rest });
    joined.push({ tokens, parts });
  };
  const finish = () => {
    for (const { tokens, parts } of joined) {
      tokens.length = 0;
      for (const part of parts) for (const token of part) tokens.push(token);
    }
  };
  return { edited, addTo, finish, tokensOf: (content) => styled.get(content) ?? tokenize(content) };
}
