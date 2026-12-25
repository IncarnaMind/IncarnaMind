/**
 * What a Mind imported from a Word file (#104) keeps beside its Blocks, in its
 * Yjs document: the file (`MIND_WORD_FIELD`), how far the import has got and
 * what it did, and where each node came from (`MIND_WORD_SOURCES_FIELD`), so
 * export can write into the original package (#105). Kept in maps rather than
 * in the nodes' attributes, as `textOrigins` is (ADR-0003). Shared by the
 * core, the editor and the tests.
 */

import * as Y from "yjs";
import {
  CITATION_NODE,
  FOOTNOTE_NODE,
  MIND_WORD_FIELD,
  MIND_WORD_SOURCES_FIELD,
  PROPOSAL_ATTRIBUTE,
  WORD_LOOK_ATTRIBUTE,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
  type WordAtomAttributes,
  type WordAtomKind,
  type WordFileInfo,
  type WordImportProgress,
  type WordImportReport,
  type WordNoteNumbering,
  type WordOrigin,
  type WordSource,
} from "../core/api";
import { countingMarksOf, keyedMarkOf } from "./markKeys";
import { targetHash } from "./proposals";
import { isRecord } from "./record";

/** Atoms that show nothing: they only keep their place in the text. */
export const INVISIBLE_WORD_ATOMS: ReadonlySet<WordAtomKind> = new Set([
  "bookmark",
  "range",
  "columnBreak",
  "hidden",
]);

/** Atoms drawn as a line across the text, as Word draws them with its marks shown (#746). */
export const BREAK_WORD_ATOMS: ReadonlySet<WordAtomKind> = new Set(["sectionBreak", "pageBreak"]);

/** Atoms a file can hold twice, having no id that would clash: a copy is written from the XML again. */
export const COPYABLE_WORD_ATOMS: ReadonlySet<WordAtomKind> = new Set([
  "field",
  "equation",
  "symbol",
  "pageBreak",
]);

const KINDS: ReadonlySet<string> = new Set<WordAtomKind>([
  "field",
  "control",
  "textBox",
  "shape",
  "smartArt",
  "chart",
  "picture",
  "object",
  "equation",
  "symbol",
  "footnote",
  "endnote",
  "comment",
  "insertion",
  "deletion",
  "hidden",
  "bookmark",
  "range",
  "sectionBreak",
  "pageBreak",
  "columnBreak",
  "table",
  "header",
  "footer",
  "other",
]);

const PARAGRAPH_KEY = /^p[0-9a-z]{1,16}$/;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** An atom's attributes as stored, with anything missing or malformed read as empty. */
export function readWordAtom(attributes: Record<string, unknown>): WordAtomAttributes {
  const kind = typeof attributes.kind === "string" && KINDS.has(attributes.kind);
  const info = isRecord(attributes.info) ? attributes.info : null;
  const looks = Array.isArray(info?.looks)
    ? info.looks.filter((key): key is string => typeof key === "string" && PARAGRAPH_KEY.test(key))
    : [];
  return {
    kind: kind ? (attributes.kind as WordAtomKind) : "other",
    label: text(attributes.label),
    text: text(attributes.text),
    source: typeof attributes.source === "string" ? attributes.source : null,
    hash: typeof attributes.hash === "string" ? attributes.hash : null,
    info: info && {
      ...(typeof info.author === "string" && { author: info.author }),
      ...(typeof info.date === "string" && { date: info.date }),
      ...(typeof info.field === "string" && { field: info.field }),
      ...(info.display === true && { display: true }),
      ...(info.prompt === true && { prompt: true }),
      ...(info.choice === true && { choice: true }),
      ...(typeof info.hidden === "string" && { hidden: info.hidden }),
      ...(typeof info.name === "string" && { name: info.name }),
      ...(looks.length > 0 && { looks }),
    },
  };
}

/** What an atom reads as, for Questions, search and copying: the text it holds, or what it shows. */
export function wordAtomText(atom: Pick<WordAtomAttributes, "kind" | "label" | "text">): string {
  if (INVISIBLE_WORD_ATOMS.has(atom.kind) || BREAK_WORD_ATOMS.has(atom.kind)) return "";
  if (atom.kind === "deletion") return "";
  // A comment and a footnote are notes beside the text, not part of it.
  if (atom.kind === "comment" || atom.kind === "footnote" || atom.kind === "endnote") return "";
  return atom.text || atom.label;
}

/** What Word shows in a control nobody filled in, for Notes imported before `prompt` was recorded. */
const WORD_PLACEHOLDER =
  /^\s*(?:(?:click|tap|choose|enter|select)\b.*(?:\bhere\b|\bto enter\b|\ban item\b|\ba date\b)|(?:单击|点击|點擊|按一下).*(?:此处|此處|这里|這裡|输入|輸入)|选择一项|選擇一個項目)/iu;

/** Whether an atom shows its prompt, a field still to fill in, and no words of the writer's (#4978). */
export const showsPrompt = ({ kind, label, text, info }: WordAtomAttributes): boolean =>
  info?.prompt === true || (kind === "control" && WORD_PLACEHOLDER.test(text || label));

/** Where Word marks the start or end of text a tracked change moves. */
const MOVE_MARKER = /w:(?:m|customXmlM)ove(?:From|To)Range(?:Start|End)#/;

/**
 * What an atom inside a sentence adds to it, its tracked changes accepted: a control's, a field's or
 * an insertion's words, nothing for a deletion or hidden text; null for an atom that holds no words of the
 * sentence, as a check box's sign isn't one.
 */
export function wordAtomInSentence(attributes: Record<string, unknown>): string | null {
  const atom = readWordAtom(attributes);
  if (atom.kind === "deletion" || atom.kind === "hidden") return "";
  if (MOVE_MARKER.test(atom.source ?? "")) return "";
  if (atom.kind !== "control" && atom.kind !== "insertion" && atom.kind !== "field") return null;
  const words = wordAtomText(atom);
  if (atom.info?.field === "TOC" || showsPrompt(atom)) return null;
  // Word keeps an insertion someone else then deleted as an insertion with no words left.
  if (atom.kind === "insertion") return words;
  if (words.trim() === "") return atom.info?.hidden ? "" : null;
  if (wordBoxSign(attributes) !== null) return null;
  return atom.kind === "control" && !/[\p{L}\p{N}]/u.test(words) ? null : words;
}

const BOX_SIGN = /[\u2610-\u2612\u25a0\u25a1\u2713\u2714]/u;

/** The sign a form's box to tick shows, a control's or a legacy field's; null for any other atom. */
export function wordBoxSign(attributes: Record<string, unknown>): string | null {
  const atom = readWordAtom(attributes);
  const shown = wordAtomText(atom).trim();
  const holds = atom.kind === "control" || atom.kind === "field";
  return holds && shown.length === 1 && BOX_SIGN.test(shown) ? shown : null;
}

/** Whether an atom is a drop-down, a control's or a legacy field's. */
export const isDropDown = ({ info }: Pick<WordAtomAttributes, "info">): boolean =>
  info?.choice === true || info?.field === "FORMDROPDOWN";

const wordMap = (doc: Y.Doc) => doc.getMap<unknown>(MIND_WORD_FIELD);
const sourcesMap = (doc: Y.Doc) => doc.getMap<unknown>(MIND_WORD_SOURCES_FIELD);

/** The Word file the Mind was imported from, or null for a Mind that wasn't. */
export function wordFileOf(doc: Y.Doc): WordFileInfo | null {
  const file = wordMap(doc).get("file");
  if (!isRecord(file)) return null;
  const { name, sha256, size, part, documentId } = file;
  if (typeof name !== "string" || typeof sha256 !== "string" || typeof part !== "string") {
    return null;
  }
  return {
    name,
    sha256,
    size: typeof size === "number" ? size : 0,
    part,
    documentId: typeof documentId === "string" && documentId !== "" ? documentId : null,
  };
}

/** How far the import has got; null once it is done, or for a Mind that wasn't imported. */
export function wordImportProgressOf(doc: Y.Doc): WordImportProgress | null {
  const progress = wordMap(doc).get("import");
  if (!isRecord(progress)) return null;
  const { done, total } = progress;
  if (typeof done !== "number" || typeof total !== "number" || done >= total) return null;
  return { done, total, ...(progress.stopped === true && { stopped: true as const }) };
}

export function wordReportOf(doc: Y.Doc): WordImportReport | null {
  const report = wordMap(doc).get("report");
  return isRecord(report) ? (report as unknown as WordImportReport) : null;
}

export function setWordReport(doc: Y.Doc, report: WordImportReport): void {
  wordMap(doc).set("report", report);
}

/** The highest first number a file's notes are read with: past it, a damaged file's, which starts at 1. */
export const MAX_NOTE_START = 9999;

const noteNumbering = (value: unknown) => {
  if (!isRecord(value)) return null;
  const { format, start } = value;
  return {
    format: typeof format === "string" && /^[A-Za-z]{1,40}$/.test(format) ? format : "decimal",
    start:
      typeof start === "number" && Number.isInteger(start) && start >= 0 && start <= MAX_NOTE_START
        ? start
        : 1,
  };
};

/**
 * How the Word file numbers its notes (#746); null for a Mind imported before
 * its notes were its own, which `convertWordParts` hasn't converted yet.
 */
export function wordNoteNumberingOf(doc: Y.Doc): WordNoteNumbering | null {
  const notes = wordMap(doc).get("notes");
  if (!isRecord(notes)) return null;
  return {
    footnote: noteNumbering(notes.footnote) ?? { format: "decimal", start: 1 },
    endnote: noteNumbering(notes.endnote) ?? { format: "lowerRoman", start: 1 },
  };
}

export function setWordNoteNumbering(doc: Y.Doc, numbering: WordNoteNumbering): void {
  wordMap(doc).set("notes", {
    footnote: { ...numbering.footnote },
    endnote: { ...numbering.endnote },
  });
}

export function wordOriginOf(doc: Y.Doc): WordOrigin | null {
  const origin = wordMap(doc).get("origin");
  return origin === "own" || origin === "someone-else" ? origin : null;
}

/** Records the file and whose it is, and that nothing of it has been written yet. Inside a transaction. */
export function startWordImport(
  doc: Y.Doc,
  file: WordFileInfo,
  origin: WordOrigin,
  report: WordImportReport,
  total: number,
): void {
  const map = wordMap(doc);
  map.set("file", { ...file });
  map.set("origin", origin);
  map.set("report", report);
  map.set("import", { done: 0, total } satisfies WordImportProgress);
  map.set("controls", "open");
}

/** Names the Document the original became after the import, when adding it then failed (#720). */
export function linkWordFileDocument(doc: Y.Doc, documentId: string): void {
  const map = wordMap(doc);
  const file = map.get("file");
  if (isRecord(file)) map.set("file", { ...file, documentId });
}

/** Records how many top-level Blocks have been written. Inside the transaction that wrote them. */
export function recordWordImportProgress(doc: Y.Doc, done: number, total: number): void {
  wordMap(doc).set("import", { done, total } satisfies WordImportProgress);
}

/** How many top-level Blocks the import has written so far: all of them once it is done. */
export function wordImportDone(doc: Y.Doc): number {
  const progress = wordMap(doc).get("import");
  return isRecord(progress) && typeof progress.done === "number" ? progress.done : 0;
}

/** Whether an import began before content controls opened, counting each control as one Block (#4978). */
export const begunWithControlsClosed = (doc: Y.Doc): boolean =>
  wordMap(doc).get("controls") !== "open";

export function wordSourceOf(doc: Y.Doc, nodeId: string): WordSource | null {
  const source = sourcesMap(doc).get(nodeId);
  if (!isRecord(source) || typeof source.n !== "string" || typeof source.f !== "string") {
    return null;
  }
  return typeof source.p === "string"
    ? { n: source.n, p: source.p, f: source.f }
    : { n: source.n, f: source.f };
}

export function setWordSource(doc: Y.Doc, nodeId: string, source: WordSource): void {
  sourcesMap(doc).set(nodeId, { ...source });
}

/** Calls `listener` whenever what the Mind keeps about its Word file changes. Returns how to stop. */
export function observeWordFile(doc: Y.Doc, listener: () => void): () => void {
  const map = wordMap(doc);
  map.observe(listener);
  return () => map.unobserve(listener);
}

/**
 * Attributes that don't change what a node is: its id, whether Questions read it, a Proposal on
 * it, its Word look (given later to earlier imports, which mustn't count as an edit).
 */
const NOT_CONTENT = new Set(["id", "includeInContext", PROPOSAL_ATTRIBUTE, WORD_LOOK_ATTRIBUTE]);
const NOT_CITATION_CONTENT = new Set([
  ...NOT_CONTENT,
  "check",
  "checkReason",
  "unsure",
  "pageChecked",
]);
const NOT_TEXT_CONTENT = new Set([WORD_RUN_MARK, WORD_TAB_MARK]);
/** Mark attributes that are how a link opens, not where it leads. */
const NOT_MARK_CONTENT = new Set(["target", "rel", "class"]);

/** A value with its keys sorted and its empty ones left out, for hashing. */
export function sorted(value: unknown, skip: ReadonlySet<string> = new Set()): unknown {
  if (Array.isArray(value)) return value.map((each) => sorted(each));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => !skip.has(key) && value[key] !== null && value[key] !== undefined)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

/**
 * A footnote's text is left out of what holds it: the note has a source and a
 * fingerprint of its own (#746), so editing it doesn't make its paragraph edited.
 */
function canonical(node: Y.XmlElement | Y.XmlText, rejoin = true, root = true): unknown {
  if (node instanceof Y.XmlText) {
    const runs: [string, Record<string, unknown>][] = [];
    for (const run of node.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      const marks = Object.fromEntries(
        Object.keys(run.attributes ?? {})
          .filter((mark) => !NOT_TEXT_CONTENT.has(mark))
          .flatMap((key): [string, unknown][] => {
            // A keyed mark reads the same under its own key as under its name (#2996), unless the
            // words hold several of it, as they can comments (#2585).
            const keyed = keyedMarkOf(key);
            const counting = keyed ? countingMarksOf(keyed, run.attributes) : [];
            if (keyed && !counting.some((each) => each.key === key)) return [];
            const name = counting.length > 1 ? key : (keyed ?? key);
            return [[name, sorted(run.attributes?.[key], NOT_MARK_CONTENT)]];
          })
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      );
      const last = runs.at(-1);
      // Rejoin text that only a left-out mark split, so adding the mark keeps the fingerprint.
      if (
        rejoin &&
        typeof run.insert === "string" &&
        last &&
        last[0] !== "￼" &&
        JSON.stringify(last[1]) === JSON.stringify(marks)
      ) {
        last[0] += run.insert;
      } else {
        runs.push([typeof run.insert === "string" ? run.insert : "￼", marks]);
      }
    }
    return runs;
  }
  const children =
    !root && node.nodeName === FOOTNOTE_NODE
      ? []
      : node
          .toArray()
          .filter((child) => child instanceof Y.XmlElement || child instanceof Y.XmlText)
          .map((child) => canonical(child as Y.XmlElement | Y.XmlText, rejoin, false));
  const skip = node.nodeName === CITATION_NODE ? NOT_CITATION_CONTENT : NOT_CONTENT;
  return [node.nodeName, sorted(node.getAttributes(), skip), children];
}

/**
 * A node's fingerprint: what it holds, its text, marks and attributes, but not
 * its id, so a node whose fingerprint has changed since it was imported was
 * edited. The same in the core and the editor.
 */
export function wordFingerprint(element: Y.XmlElement): string {
  return targetHash(JSON.stringify(canonical(element)));
}

/** As recorded by versions before Minds kept the Word look, which didn't rejoin text. */
export function wordFingerprintBeforeLook(element: Y.XmlElement): string {
  return targetHash(JSON.stringify(canonical(element, false)));
}
