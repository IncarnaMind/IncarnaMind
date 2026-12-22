/**
 * Where a Word file holds the marks IncarnaMind writes around its Citations (#109): one reading of
 * the file, kept with it, which opening the file, writing back into it and remembering what was
 * written all use.
 */
import { createHash } from "node:crypto";
import type { NodeJSON } from "../shared/blockJson";
import { claimSentenceFrame } from "../shared/claimSentences";
import type { InlineTextPiece } from "../shared/inlineText";
import { readProposalAttribute } from "../shared/proposals";
import { comparableCheckSentence } from "../shared/sentences";
import { readWordAtom, wordAtomText } from "../shared/wordFiles";
import {
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
} from "./api";
import type { WordDocument } from "./documents/formats/docxImport";
import { descendants, textOf as xmlTextOf } from "./documents/formats/xml";
import {
  isCitationBookmark,
  normalizeCitationBookmark,
  normalizeWordFootnoteText,
} from "./exports/wordCitationMarks";

const NOTEREF_RE = /\bNOTEREF\s+([^\s\\]+)/i;
const RANGE_RE = /^w:r#(\d+)\.\.w:r#(\d+)$/;

/** Extracts the target bookmark name from a `NOTEREF` field's XML in `wordDoc`. */
export function noterefTargetBookmark(wordDoc: WordDocument, source: string): string | null {
  const single = wordDoc.places.get(source);
  if (single) {
    const instr =
      single.name === "w:fldSimple"
        ? (single.attrs["w:instr"] ?? "")
        : descendants(single, "w:instrText").map(xmlTextOf).join("");
    return NOTEREF_RE.exec(instr)?.[1] ?? null;
  }
  const range = RANGE_RE.exec(source);
  if (!range) return null;
  const from = Number(range[1]);
  const to = Number(range[2]);
  let instr = "";
  for (let index = from; index <= to; index++) {
    const run = wordDoc.places.get(`w:r#${index}`);
    if (!run) continue;
    for (const part of descendants(run, "w:instrText")) instr += xmlTextOf(part);
  }
  return NOTEREF_RE.exec(instr)?.[1] ?? null;
}

/** Plain text of an imported `FOOTNOTE_NODE`, matching `footnoteExpectedText` when unedited. */
export function importedFootnoteText(node: NodeJSON): string {
  const read = (each: NodeJSON): string => {
    if (each.type === "text") return each.text ?? "";
    if (each.type === "hardBreak") return "\n";
    if (each.type === WORD_ATOM_NODE) return wordAtomText(readWordAtom(each.attrs ?? {}));
    return (each.content ?? []).map(read).join("");
  };
  return normalizeWordFootnoteText((node.content ?? []).map(read).join(""));
}

export interface WordCitationPlace {
  /** The footnote, the footnote kept as is, or the `NOTEREF` field in the file's Blocks. */
  node: NodeJSON;
  source: string;
  /** The `_im_*` bookmark around it, in lower case; null for a note that isn't IncarnaMind's. */
  bookmark: string | null;
  /** The `NOTEREF`'s target, in lower case; null for a footnote. */
  refersTo: string | null;
  /**
   * Its footnote's words: null for one a footnote can't hold, such as one with tracked changes in
   * it, and undefined for a `NOTEREF` whose footnote is no longer in the file.
   */
  text: string | null | undefined;
  /** The words of the sentence it stands on, for comparing with those it was saved on. */
  sentence(): string;
}

export interface WordCitationPlaces {
  places: WordCitationPlace[];
  /** The `_im_*` marks inside a tracked change, or around one, that is kept as is. */
  tracked: ReadonlySet<string>;
  /** The footnote a bookmark is around, by the bookmark's name in lower case. */
  footnoteOf: ReadonlyMap<string, WordCitationPlace>;
  /** Where a bookmark a `NOTEREF` points at, or a Citation's own, starts and ends, by its name in lower case. */
  boundsOf: ReadonlyMap<string, readonly string[]>;
}

interface OpenBookmark {
  name: string;
  isCitation: boolean;
  closed: boolean;
}

/** The inline nodes a sentence is read without: they stand beside its words. */
const isBesideWords = (node: NodeJSON): boolean => {
  if (node.type === FOOTNOTE_NODE) return true;
  if (node.type !== WORD_ATOM_NODE) return false;
  const atom = readWordAtom(node.attrs ?? {});
  return (
    ["bookmark", "range", "comment", "footnote", "endnote"].includes(atom.kind) ||
    (atom.kind === "field" && atom.info?.field === "NOTEREF")
  );
};

/** What waits on an inline node: an insertion, a deletion, or neither. */
function waitingOn(node: NodeJSON): "insert" | "delete" | null {
  const marks = node.marks ?? [];
  if (marks.some((mark) => mark.type === PROPOSAL_DELETE_MARK)) return "delete";
  if (marks.some((mark) => mark.type === PROPOSAL_INSERT_MARK)) return "insert";
  if (node.type === WORD_ATOM_NODE) {
    const { kind } = readWordAtom(node.attrs ?? {});
    if (kind === "insertion") return "insert";
    if (kind === "deletion") return "delete";
  }
  return readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE])?.kind ?? null;
}

const shownText = (node: NodeJSON): string => {
  if (node.type === WORD_ATOM_NODE) {
    const atom = readWordAtom(node.attrs ?? {});
    return atom.kind === "deletion" ? atom.text : wordAtomText(atom);
  }
  return typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
};

/** Gives the words of the sentence a node of the paragraph stands on, without what `leftOut` waits on. */
function sentenceReader(content: readonly NodeJSON[], leftOut: "insert" | "delete") {
  let at = 0;
  const starts = new Map<NodeJSON, number>();
  const pieces: InlineTextPiece[] = [];
  for (const node of content) {
    starts.set(node, at);
    if (waitingOn(node) === leftOut) continue;
    const beside = isBesideWords(node);
    const shown = beside ? "" : shownText(node);
    const size = node.type === "text" ? (node.text ?? "").length : 1;
    const place = { from: at, to: at + size };
    at += size;
    if (node.type === "text") pieces.push({ kind: "text", text: node.text ?? "", ...place });
    else if (node.type === "hardBreak") pieces.push({ kind: "break", ...place });
    else if (beside) pieces.push({ kind: "citation", ...place });
    else pieces.push({ kind: "atom", ...place, ...(shown !== "" && { shown }) });
  }
  const frame = claimSentenceFrame(pieces);
  return (node: NodeJSON): string => {
    const from = starts.get(node) ?? 0;
    const span = frame.spans.find((each) => each.from <= from && from < each.extent);
    return comparableCheckSentence(span?.text ?? frame.text);
  };
}

const digest = (words: string): string =>
  createHash("sha256").update(words).digest("hex").slice(0, 32);

/** The words of a table row's cells, or of any Block, as one text. */
function wordsWithin(node: NodeJSON): string {
  const of = (each: NodeJSON): string =>
    each.type === "text"
      ? `${waitingOn(each) ?? ""}\0${each.text ?? ""}`
      : each.content && each.type !== FOOTNOTE_NODE
        ? each.content.map(of).join(each.type === "paragraph" ? "" : "\n")
        : isBesideWords(each)
          ? ""
          : shownText(each);
  return comparableCheckSentence(of(node));
}

/**
 * The words a mark's sentence is compared by. A sentence with someone's changes waiting reads as it
 * was and as it would be, so accepting or rejecting them in Word counts as rewriting it; one in a
 * table's cell reads with its row and the table's first row, which say what the cell is about.
 */
function sentenceWords() {
  const readers = new Map<NodeJSON, (node: NodeJSON) => string>();
  const rows = new Map<NodeJSON, string>();
  const rowWords = (row: NodeJSON): string => {
    const known = rows.get(row) ?? digest(wordsWithin(row));
    rows.set(row, known);
    return known;
  };
  const readerOf = (paragraph: NodeJSON) => {
    const known = readers.get(paragraph);
    if (known) return known;
    const content = paragraph.content ?? [];
    const after = sentenceReader(content, "delete");
    const before = content.some((node) => waitingOn(node) !== null)
      ? sentenceReader(content, "insert")
      : after;
    const read = (node: NodeJSON) =>
      before === after ? after(node) : `${after(node)}\0${before(node)}`;
    readers.set(paragraph, read);
    return read;
  };
  return (node: NodeJSON, paragraph: NodeJSON | null, tableRows: readonly NodeJSON[]): string =>
    digest([paragraph ? readerOf(paragraph)(node) : "", ...tableRows.map(rowWords)].join("\0\0"));
}

/** The `_im_*` marks inside a tracked change kept as is, or the one it is inside. */
function marksInChange(wordDoc: WordDocument, source: string, around: string | null): string[] {
  const change = wordDoc.places.get(source);
  if (!change) return [];
  const hasFootnotes =
    descendants(change, "w:footnoteReference").length > 0 ||
    descendants(change, "w:instrText").some((el) => NOTEREF_RE.test(xmlTextOf(el))) ||
    descendants(change, "w:delInstrText").some((el) => NOTEREF_RE.test(xmlTextOf(el))) ||
    descendants(change, "w:fldSimple").some((el) => NOTEREF_RE.test(el.attrs["w:instr"] ?? ""));
  if (!hasFootnotes) return [];
  const inside = descendants(change, "w:bookmarkStart").flatMap((start) => {
    const name = start.attrs["w:name"];
    return name && isCitationBookmark(name) ? [normalizeCitationBookmark(name)] : [];
  });
  return inside.length > 0 ? inside : around === null ? [] : [around];
}

function readPlaces(wordDoc: WordDocument): WordCitationPlaces {
  const places: WordCitationPlace[] = [];
  const tracked = new Set<string>();
  const boundsOf = new Map<string, string[]>();
  /** The bookmarks open now by their id, and the open Citation marks in the order they opened. */
  const open = new Map<string, OpenBookmark>();
  const marks: OpenBookmark[] = [];
  /** Each footnote with the bookmarks around it, told apart once every `NOTEREF` target is known. */
  const events: (
    | { kind: "start" | "end"; name: string }
    | { kind: "footnote"; place: WordCitationPlace }
  )[] = [];
  const targets = new Set<string>();
  const wordsOf = sentenceWords();

  const around = (): string | null => {
    while (marks.at(-1)?.closed) marks.pop();
    return marks.at(-1)?.name ?? null;
  };
  const bookmark = (source: string) => {
    const element = wordDoc.places.get(source);
    const id = element?.attrs["w:id"];
    if (!element || id === undefined) return;
    if (element.name === "w:bookmarkEnd") {
      const closing = open.get(id);
      if (!closing) return;
      closing.closed = true;
      open.delete(id);
      boundsOf.get(closing.name)?.push(source);
      if (!closing.isCitation) events.push({ kind: "end", name: closing.name });
      return;
    }
    const name = element.attrs["w:name"]?.toLowerCase();
    if (element.name !== "w:bookmarkStart" || !name) return;
    const opened = { name, isCitation: isCitationBookmark(name), closed: false };
    open.set(id, opened);
    boundsOf.set(name, [...(boundsOf.get(name) ?? []), source]);
    if (opened.isCitation) marks.push(opened);
    else events.push({ kind: "start", name });
  };

  const visit = (
    nodes: readonly NodeJSON[],
    paragraph: NodeJSON | null,
    rows: readonly NodeJSON[],
    head: NodeJSON | null,
  ) => {
    const add = (
      node: NodeJSON,
      source: string,
      more: Pick<WordCitationPlace, "refersTo" | "text">,
    ) => {
      const place = {
        node,
        source,
        bookmark: around(),
        ...more,
        sentence: () => wordsOf(node, paragraph, rows),
      };
      places.push(place);
      return place;
    };
    for (const node of nodes) {
      if (node.type === WORD_ATOM_NODE) {
        const atom = readWordAtom(node.attrs ?? {});
        if (!atom.source) continue;
        if (atom.kind === "bookmark") bookmark(atom.source);
        else if (atom.kind === "field" && atom.info?.field === "NOTEREF") {
          const refersTo = noterefTargetBookmark(wordDoc, atom.source)?.toLowerCase() ?? "";
          targets.add(refersTo);
          add(node, atom.source, { refersTo, text: undefined });
        } else if (atom.kind === "footnote") {
          events.push({
            kind: "footnote",
            place: add(node, atom.source, { refersTo: null, text: null }),
          });
        } else if (atom.kind === "insertion" || atom.kind === "deletion") {
          for (const name of marksInChange(wordDoc, atom.source, around())) tracked.add(name);
        }
        continue;
      }
      if (node.type === FOOTNOTE_NODE) {
        const source = node.attrs?.endnote === true ? null : node.attrs?.source;
        if (typeof source !== "string") continue;
        events.push({
          kind: "footnote",
          place: add(node, source, { refersTo: null, text: importedFootnoteText(node) }),
        });
        continue;
      }
      if (!node.content) continue;
      if (node.type === "tableRow") {
        visit(
          node.content,
          null,
          head && head !== node ? [...rows, head, node] : [...rows, node],
          head,
        );
      } else {
        const isText = node.type === "paragraph" || node.type === "heading";
        const first = node.type === "table" ? (node.content[0] ?? null) : head;
        visit(node.content, isText ? node : paragraph, rows, first);
      }
    }
  };
  visit(wordDoc.structure.blocks, null, [], null);

  const footnoteOf = new Map<string, WordCitationPlace>();
  const openTargets = new Set<string>();
  for (const event of events) {
    if (event.kind === "footnote") {
      for (const name of openTargets) footnoteOf.set(name, event.place);
    } else if (targets.has(event.name)) {
      if (event.kind === "start") openTargets.add(event.name);
      else openTargets.delete(event.name);
    }
  }
  for (const place of places) {
    if (place.refersTo !== null) place.text = footnoteOf.get(place.refersTo)?.text;
  }
  for (const { bookmark: name } of places) if (name !== null) tracked.delete(name);
  return { places, tracked, footnoteOf, boundsOf };
}

const read = new WeakMap<WordDocument, WordCitationPlaces>();

/** The marks of a Word file as it was read, before any Citation in it is restored. */
export function wordCitationPlaces(wordDoc: WordDocument): WordCitationPlaces {
  const known = read.get(wordDoc) ?? readPlaces(wordDoc);
  read.set(wordDoc, known);
  return known;
}
