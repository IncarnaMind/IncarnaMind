/**
 * Copying Blocks with their Citations (#102): a copy's Citations as footnotes. The HTML keeps
 * each Citation as it was, so it pastes back into IncarnaMind as a Citation, and shows it as
 * Word writes a footnote: a numbered marker in the text and a footnote list after it. Word
 * pastes those as footnotes; where footnotes can't be pasted, they read as numbered markers with
 * a list of Sources. The plain text has the same markers and a Sources list. A source and place
 * cited again takes the first note's number and has no note of its own (#1552), as in a Word
 * export.
 */
import { getTextBetween, getTextSerializersFromSchema, type TextSerializer } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  CITATION_NODE,
  type CitationAttributes,
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
} from "../../../core/api";
import {
  gateCitation,
  type WallGate,
  withheldDocumentLabel,
} from "../../../core/checkRecord/wallGate";
import type { Language } from "../../../core/language";
import { readChart } from "../../../shared/charts";
import { citationState, citationSubject } from "../../../shared/citations";
import { FootnoteNumbering, type MarkRun, sharedMarkOf } from "../../../shared/footnoteNumbers";
import { translate } from "../../../shared/i18n";
import type { Translate } from "../../../shared/locations";
import { readProposalAttribute } from "../../../shared/proposals";
import { type SourceContext, sourceText } from "../../../shared/sources";
import { tableText } from "./tableText";

type Cited = Partial<CitationAttributes>;

/** The list the footnotes are kept in; pasting it back into a Mind skips it (see `Citation`). */
export const NOTES_ATTRIBUTE = "data-citation-notes";

/** The Citations in a fragment that take a number, top to bottom: not those in a footnote the User wrote. */
export function citationsIn(fragment: Fragment): Cited[] {
  const found: Cited[] = [];
  fragment.descendants((node) => {
    if (node.type.name === FOOTNOTE_NODE) return false;
    if (node.type.name === CITATION_NODE) found.push(node.attrs as Cited);
    return true;
  });
  return found;
}

function validWithheldLabelSet(
  walledFolderNames: ReadonlySet<string> | undefined,
  t: Translate,
): ReadonlySet<string> {
  if (!walledFolderNames || walledFolderNames.size === 0) return new Set();
  return new Set([...walledFolderNames].map((folder) => withheldDocumentLabel(folder, t)));
}

function resolvedWithheldLabel(
  citation: Cited,
  walledFolder: string | null,
  validLabels: ReadonlySet<string>,
  t: Translate,
): string {
  if (walledFolder !== null && walledFolder.trim() !== "") {
    return withheldDocumentLabel(walledFolder, t);
  }
  const rawDocId = typeof citation.documentId === "string" ? citation.documentId : "";
  const rawDocName = typeof citation.documentName === "string" ? citation.documentName : "";
  if (rawDocId === "" && validLabels.has(rawDocName)) return rawDocName;
  return withheldDocumentLabel("", t);
}

function copiedSourceText(
  citation: Cited,
  context: SourceContext,
  gate?: WallGate,
  walledFolderNames?: ReadonlySet<string>,
): { text: string; link: string | null } {
  if (gate) {
    const gated = gateCitation(citation, gate);
    if (gated.ownBlocked) {
      const t: Translate = (key, params) => translate(context.language, key, params);
      const validLabels = validWithheldLabelSet(walledFolderNames, t);
      return {
        text: resolvedWithheldLabel(citation, gated.own.walledFolder, validLabels, t),
        link: null,
      };
    }
  }
  return sourceText(citation, context);
}

/**
 * The number of each Citation's note: a source and place cited again has the first one's, and a
 * Citation a change still waiting adds or removes is a note of its own (#107), as every surface
 * numbers it (#2292).
 */
export function noteNumbers(
  citations: readonly Cited[],
  context: SourceContext,
  gate?: WallGate,
  walledFolderNames?: ReadonlySet<string>,
): number[] {
  const numbering = new FootnoteNumbering();
  const t: Translate = (key, params) => translate(context.language, key, params);
  const validLabels = validWithheldLabelSet(walledFolderNames, t);
  return citations.map((citation) => {
    const pending =
      readProposalAttribute((citation as Record<string, unknown>)[PROPOSAL_ATTRIBUTE]) !== null;
    if (pending) return numbering.footnote();
    if (gate) {
      const gated = gateCitation(citation, gate);
      if (gated.ownBlocked) {
        const state = citationState(citation, context.documents, context.kept);
        return numbering.citation({
          documentId: null,
          documentName: resolvedWithheldLabel(citation, gated.own.walledFolder, validLabels, t),
          contentHash: null,
          location: null,
          unverified: state.check !== "found",
          link: null,
        }).number;
      }
    }
    return numbering.citation(citationSubject(citation, context)).number;
  });
}

/**
 * The Citations (by their place in `citationsIn`) whose number an earlier one in their run of
 * Citations side by side already shows: one marker stands for them all (#3654), as the Note
 * shows each number once in such a run (`sharedMarkOf`).
 */
export function besideRepeats(fragment: Fragment, numbers: readonly number[]): Set<number> {
  const repeats = new Set<number>();
  let index = 0;
  /** One inline of a run, with its place among the Citations when it is one. */
  type Piece = { node: ProseMirrorNode; citation: number | null };
  const shown: MarkRun<Piece> = {
    noteOf: ({ citation }) => {
      const number = citation === null ? undefined : numbers[citation];
      return number === undefined ? null : String(number);
    },
    isCitation: ({ citation }) => citation !== null,
    isSpace: ({ node }) => node.isText && (node.text ?? "").trim() === "",
  };
  // A run of inline content: a text block's, or the copy's own when it is part of one paragraph.
  const run = (content: Fragment) => {
    const pieces: Piece[] = [];
    content.forEach((child) => {
      const citation = child.type.name === CITATION_NODE ? index++ : null;
      pieces.push({ node: child, citation });
      if (citation === null && !child.isInline) block(child);
    });
    pieces.forEach((piece, at) => {
      if (piece.citation !== null && sharedMarkOf(pieces, at, shown) !== null) {
        repeats.add(piece.citation);
      }
    });
  };
  const block = (node: ProseMirrorNode) => {
    if (node.type.name === FOOTNOTE_NODE) return;
    if (node.isTextblock) run(node.content);
    else node.forEach(block);
  };
  run(fragment);
  return repeats;
}

/** What marks the visible "[n]" to other apps, as comments until `wordFootnoteHtml` writes Word's own. */
const FALLBACK_START = "[if !supportFootnotes]";
const FALLBACK_END = "[endif]";

/**
 * A marker and what it points at, as Word's clipboard names a footnote's two ends. Word reads the
 * span `mso-special-character:footnote` as the footnote's own number, which it keeps up to date;
 * the "[n]" inside the conditional block is for every app that isn't Word.
 */
function marker(document: Document, number: number, end: "reference" | "note"): HTMLElement {
  const anchor = document.createElement("a");
  anchor.setAttribute("style", `mso-footnote-id:ftn${number}`);
  anchor.setAttribute("href", end === "reference" ? `#_ftn${number}` : `#_ftnref${number}`);
  anchor.setAttribute("name", end === "reference" ? `_ftnref${number}` : `_ftn${number}`);
  anchor.setAttribute("title", "");
  const mark = document.createElement(end === "reference" ? "sup" : "span");
  mark.setAttribute("class", "MsoFootnoteReference");
  const automatic = document.createElement("span");
  automatic.setAttribute("style", "mso-special-character:footnote");
  const visible = document.createElement("span");
  visible.setAttribute("class", "MsoFootnoteReference");
  visible.textContent = `[${number}]`;
  automatic.append(
    document.createComment(FALLBACK_START),
    visible,
    document.createComment(FALLBACK_END),
  );
  mark.append(automatic);
  anchor.append(mark);
  return anchor;
}

/**
 * Clipboard HTML with the fallback markers written as Word's conditional blocks,
 * `<![if !supportFootnotes]>…<![endif]>`, which Word skips and every other app shows. A DOM
 * serializer can only write them as comments, so this runs on the HTML string.
 */
export const wordFootnoteHtml = (html: string): string =>
  html
    .replaceAll(`<!--${FALLBACK_START}-->`, `<!${FALLBACK_START}>`)
    .replaceAll(`<!--${FALLBACK_END}-->`, `<!${FALLBACK_END}>`);

/** Not a footnote of its own, so Word can't number it: the first note's number, linked to it. */
function repeatMarker(document: Document, number: number): HTMLElement {
  const mark = document.createElement("sup");
  mark.setAttribute("class", "MsoFootnoteReference");
  const anchor = document.createElement("a");
  anchor.setAttribute("href", `#_ftn${number}`);
  anchor.append(
    document.createComment(FALLBACK_START),
    document.createTextNode("["),
    document.createComment(FALLBACK_END),
    document.createTextNode(String(number)),
    document.createComment(FALLBACK_START),
    document.createTextNode("]"),
    document.createComment(FALLBACK_END),
  );
  mark.append(anchor);
  return mark;
}

/** A footnote's text, its address a link when it has one. */
function noteText(document: Document, text: string, link: string | null): Node[] {
  const at = link === null ? -1 : text.indexOf(link);
  if (link === null || at < 0) return [document.createTextNode(text)];
  const a = document.createElement("a");
  a.setAttribute("href", link);
  a.textContent = link;
  return [
    document.createTextNode(text.slice(0, at)),
    a,
    document.createTextNode(text.slice(at + link.length)),
  ];
}

function citationAttrsFromSpan(span: HTMLElement): Cited {
  const verdictDocsRaw = span.getAttribute("data-verdict-documents");
  let verdictDocuments: string[] | undefined;
  if (verdictDocsRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(verdictDocsRaw);
      if (Array.isArray(parsed) && parsed.every((id): id is string => typeof id === "string")) {
        verdictDocuments = parsed;
      }
    } catch {
      verdictDocuments = undefined;
    }
  }
  const documentId = span.getAttribute("data-document-id") ?? undefined;
  const contentHash = span.getAttribute("data-content-hash") ?? undefined;
  const documentName = span.getAttribute("data-document-name") ?? undefined;
  const verdict = span.getAttribute("data-verdict") ?? undefined;
  return {
    ...(documentId !== undefined && { documentId }),
    ...(contentHash !== undefined && { contentHash }),
    ...(documentName !== undefined && { documentName }),
    ...(verdict !== undefined && { verdict }),
    ...(verdictDocuments !== undefined && { verdictDocuments }),
  };
}

/**
 * Per-attribute DOM allowlist for a walled Citation `<span>` (#4059, R1): only non-source,
 * non-model fixed-enum/boolean attributes survive in clipboard HTML. Every other attribute
 * (including `data-citation-id`, `data-proposal`, `data-proposal-id`, `data-verdict`,
 * `data-quote`, `data-kept-over`, `data-unsure`, `data-document-name`, etc. and any future
 * attribute) is removed.
 */
export const WALLED_CITATION_DOM_ATTRIBUTES: ReadonlySet<string> = new Set([
  "data-type",
  "data-check",
  "data-page-checked",
  "data-found-by-check",
]);

/**
 * Per-attribute DOM allowlist for an open Citation `<span>` when a wall is active (#4059):
 * keeps only the open Document's identity, numeric page/location, and badge flags, stripping
 * every free-text / check-detail attribute (`data-quote`, `data-check-reason`, `data-verdict`,
 * `data-verdict-documents`, `data-unsure`, `data-quoted-words`, `data-kept-over`, `data-your-note-at`,
 * `data-citation-id`, `data-proposal`, etc.).
 */
export const OPEN_UNDER_WALL_CITATION_DOM_ATTRIBUTES: ReadonlySet<string> = new Set([
  "data-type",
  "data-document-id",
  "data-document-name",
  "data-page-from",
  "data-page-to",
  "data-location",
  "data-check",
  "data-page-checked",
  "data-found-by-check",
]);

/**
 * Strips non-allowlisted attributes from copied Citation HTML using the shared wall gate (#4059),
 * so clipboard HTML never carries check output, source text, or source identity drawn from a
 * kept-inside Folder. With no kept-inside Folder, every attribute stays as it was.
 */
export function gateCopiedCitations(
  root: ParentNode,
  fragment: Fragment,
  gate: WallGate,
  language: Language = "en",
  walledFolderNames?: ReadonlySet<string>,
): void {
  const citations: Cited[] = [];
  fragment.descendants((node) => {
    if (node.type.name === CITATION_NODE) citations.push(node.attrs as Cited);
    return true;
  });
  const spans = [...root.querySelectorAll<HTMLElement>(`span[data-type="${CITATION_NODE}"]`)];
  if (spans.length === 0) return;
  const aligned = spans.length === citations.length;
  const t: Translate = (key, params) => translate(language, key, params);
  const validLabels = validWithheldLabelSet(walledFolderNames, t);
  spans.forEach((span, index) => {
    const attrs = aligned ? (citations[index] ?? {}) : citationAttrsFromSpan(span);
    const gated = gateCitation(attrs, gate);
    if (gated.ownBlocked) {
      for (const attr of [...span.attributes]) {
        if (!WALLED_CITATION_DOM_ATTRIBUTES.has(attr.name)) span.removeAttribute(attr.name);
      }
      const label = resolvedWithheldLabel(attrs, gated.own.walledFolder, validLabels, t);
      span.textContent = `[${label}]`;
      return;
    }
    if (!gate.seesAllDocuments) {
      for (const attr of [...span.attributes]) {
        if (!OPEN_UNDER_WALL_CITATION_DOM_ATTRIBUTES.has(attr.name)) {
          span.removeAttribute(attr.name);
        }
      }
      return;
    }
    if (gated.verdict === null) {
      span.removeAttribute("data-verdict");
      span.removeAttribute("data-verdict-documents");
    }
  });
}

/**
 * Turns the Citations in serialized HTML into numbered footnote markers and adds the footnote
 * list after it. Each Citation keeps its own element and its data, so it pastes back as one.
 * `root` is `fragment` serialized.
 */
export function addFootnotes(
  root: ParentNode,
  fragment: Fragment,
  context: SourceContext,
  gate?: WallGate,
  walledFolderNames?: ReadonlySet<string>,
): void {
  const citations = citationsIn(fragment);
  const spans = [
    ...root.querySelectorAll<HTMLElement>(`span[data-type="${CITATION_NODE}"]`),
  ].filter((span) => !span.closest(`[data-type="${FOOTNOTE_NODE}"]`));
  if (spans.length === 0 || spans.length !== citations.length) return;
  const document = spans[0]?.ownerDocument ?? window.document;
  const list = document.createElement("div");
  list.setAttribute("style", "mso-element:footnote-list");
  list.setAttribute(NOTES_ATTRIBUTE, "");
  const numbers = noteNumbers(citations, context, gate, walledFolderNames);
  const repeats = besideRepeats(fragment, numbers);
  let listed = 0;
  spans.forEach((span, index) => {
    const number = numbers[index];
    if (number === undefined) return;
    // Its own element, empty, so it still pastes back as a Citation.
    if (repeats.has(index)) {
      span.replaceChildren();
      return;
    }
    if (number <= listed) {
      span.replaceChildren(repeatMarker(document, number));
      return;
    }
    listed = number;
    const citation = citations[index] ?? {};
    span.replaceChildren(marker(document, number, "reference"));
    const { text, link } = copiedSourceText(citation, context, gate, walledFolderNames);
    const note = document.createElement("div");
    note.setAttribute("style", "mso-element:footnote");
    note.setAttribute("id", `ftn${number}`);
    const paragraph = document.createElement("p");
    paragraph.setAttribute("class", "MsoFootnoteText");
    paragraph.append(marker(document, number, "note"), " ", ...noteText(document, text, link));
    note.append(paragraph);
    list.append(note);
  });
  root.append(list);
}

const TABLE_NODE = "table";
const TABLE_ROW_NODE = "tableRow";

function tablesIn(fragment: Fragment): Set<unknown> {
  const ids = new Set<unknown>();
  fragment.descendants((node) => {
    if (node.type.name === TABLE_NODE) ids.add(node.attrs[BLOCK_ID_ATTRIBUTE]);
    return true;
  });
  return ids;
}

/** A chart of a table in the copy would write the table's values a second time. */
function withoutChartsOf(fragment: Fragment, tables: Set<unknown>): Fragment {
  const kept: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    const { source } = node.type.name === CHART_NODE ? readChart(node.attrs) : { source: null };
    if (source?.kind !== "table" || !source.blockId || !tables.has(source.blockId)) kept.push(node);
  });
  return Fragment.fromArray(kept);
}

/** prosemirror-tables copies selected cells as their rows, without the table around them. */
function withRowsAsTable(fragment: Fragment, schema: Schema): Fragment {
  const table = schema.nodes[TABLE_NODE];
  return table && fragment.firstChild?.type.name === TABLE_ROW_NODE
    ? Fragment.from(table.create(null, fragment))
    : fragment;
}

function hasBlockedFootnoteCitation(fragment: Fragment, gate: WallGate): boolean {
  let blocked = false;
  fragment.descendants((node) => {
    if (blocked) return false;
    if (node.type.name === FOOTNOTE_NODE) {
      node.descendants((child) => {
        if (blocked) return false;
        if (
          child.type.name === CITATION_NODE &&
          gateCitation(child.attrs as Cited, gate).ownBlocked
        ) {
          blocked = true;
          return false;
        }
        return true;
      });
      return false;
    }
    return true;
  });
  return blocked;
}

/** "" when the copy holds no table, no Citation, and no unsanitized walled footnote Citation. */
export function copiedText(
  copy: Fragment,
  schema: Schema,
  context: SourceContext,
  gate?: WallGate,
  walledFolderNames?: ReadonlySet<string>,
): string {
  const fragment = withRowsAsTable(copy, schema);
  const citations = citationsIn(fragment);
  const tables = tablesIn(fragment);
  const needsFootnoteGate =
    gate !== undefined && !gate.seesAllDocuments && hasBlockedFootnoteCitation(fragment, gate);
  if (citations.length === 0 && tables.size === 0 && !needsFootnoteGate) return "";
  const numbers = noteNumbers(citations, context, gate, walledFolderNames);
  const repeats = besideRepeats(fragment, numbers);
  const t: Translate = (key, params) => translate(context.language, key, params);
  const validLabels = validWithheldLabelSet(walledFolderNames, t);
  let next = 0;
  const baseSerializers = getTextSerializersFromSchema(schema);
  const textSerializers: Record<string, TextSerializer> = {
    ...baseSerializers,
    [CITATION_NODE]: () => {
      const at = next++;
      return repeats.has(at) ? "" : `[${numbers[at]}]`;
    },
    ...(gate && !gate.seesAllDocuments
      ? {
          [FOOTNOTE_NODE]: ({ node }) => {
            const inner = getTextBetween(
              node,
              { from: 0, to: node.content.size },
              {
                textSerializers: {
                  ...baseSerializers,
                  [CITATION_NODE]: ({ node: cite }) => {
                    const gated = gateCitation(cite.attrs as Cited, gate);
                    if (gated.ownBlocked) {
                      return `[${resolvedWithheldLabel(cite.attrs as Cited, gated.own.walledFolder, validLabels, t)}]`;
                    }
                    return (
                      baseSerializers[CITATION_NODE]?.({
                        node: cite,
                        pos: 0,
                        parent: node,
                        index: 0,
                        range: { from: 0, to: cite.nodeSize },
                      }) ?? ""
                    );
                  },
                },
              },
            );
            return `^[${inner}]`;
          },
        }
      : {}),
  };
  textSerializers[TABLE_NODE] = ({ node }) => tableText(node, textSerializers);
  const copied = schema.topNodeType.create(null, withoutChartsOf(fragment, tables));
  // Not `trim()`: a table's last cell may be empty, and its row ends in a tab.
  const body = getTextBetween(
    copied,
    { from: 0, to: copied.content.size },
    { textSerializers },
  ).replace(/^\n+|\n+$/g, "");
  if (citations.length === 0) return body;
  let highest = 0;
  const sources = citations
    .flatMap((citation, index) => {
      const number = numbers[index];
      if (number !== highest + 1) return [];
      highest = number;
      return [`[${number}] ${copiedSourceText(citation, context, gate, walledFolderNames).text}`];
    })
    .join("\n");
  return `${body}\n\n${translate(context.language, "citedSource.title")}\n${sources}`;
}
