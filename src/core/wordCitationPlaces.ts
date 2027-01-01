/**
 * Where a Word file holds the marks IncarnaMind writes around its Citations (#109): one reading of
 * the file, kept with it, which opening the file, writing back into it and remembering what was
 * written all use.
 */
import type { NodeJSON } from "../shared/blockJson";
import { readWordAtom, wordAtomText } from "../shared/wordFiles";
import { FOOTNOTE_NODE, WORD_ATOM_NODE } from "./api";
import type { WordDocument } from "./documents/formats/docxImport";
import { descendants, textOf as xmlTextOf } from "./documents/formats/xml";
import {
  isCitationBookmark,
  normalizeCitationBookmark,
  normalizeWordFootnoteText,
} from "./exports/wordCitationMarks";
import { sentenceWords } from "./wordCitationSentences";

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
  /** The same of its sentence as it was cut before #5013. */
  earlierSentence(): string;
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
  const earlierWordsOf = sentenceWords({ earlier: true });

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

  let fieldBookmarks: readonly { start: number; name: string }[] | null = null;
  const bookmarkInsideField = (source: string): string | null => {
    const range = RANGE_RE.exec(source);
    if (!range) return null;
    const first = wordDoc.places.get(`w:r#${range[1]}`);
    const last = wordDoc.places.get(`w:r#${range[2]}`);
    const start = first?.start;
    const end = last?.end;
    if (start === undefined || end === undefined) return null;
    fieldBookmarks ??= descendants(wordDoc.root, "w:bookmarkStart").flatMap((el) => {
      const name = el.attrs["w:name"]?.toLowerCase();
      return el.start !== undefined && name && isCitationBookmark(name)
        ? [{ start: el.start, name }]
        : [];
    });
    return fieldBookmarks.find((bm) => bm.start >= start && bm.start < end)?.name ?? null;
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
      bookmark = around(),
    ) => {
      const place = {
        node,
        source,
        bookmark,
        ...more,
        sentence: () => wordsOf(node, paragraph, rows),
        earlierSentence: () => earlierWordsOf(node, paragraph, rows),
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
          // LibreOffice moves a bookmark around a NOTEREF field between its instruction and `separate` (#4949).
          add(
            node,
            atom.source,
            { refersTo, text: undefined },
            around() ?? bookmarkInsideField(atom.source),
          );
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
