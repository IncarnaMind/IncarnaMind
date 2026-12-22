/**
 * Repairs orphaned `NOTEREF` cross-references when a Word round-trip deletes the sentence holding
 * a bookmarked footnote mark while later `NOTEREF` fields still refer to it (#1381): promotes the
 * first surviving `NOTEREF` into the footnote mark (re-bookmarked if more `NOTEREF` fields remain)
 * and keeps the footnote entry alive in `word/footnotes.xml`.
 */
import type { WordDocument } from "../../documents/formats/docxImport";
import { relationshipOfType, relationshipsOf } from "../../documents/formats/officePackage";
import {
  child,
  elements,
  local,
  parseXml,
  walk,
  type XmlElement,
} from "../../documents/formats/xml";
import type { ZipArchive } from "../../documents/formats/zip";
import {
  applySplices,
  closeTag,
  endOf,
  openTag,
  parentsOf,
  type Splice,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import { bookmarked } from "../wordml";
import { type Field, readFields, textIn } from "./readFields";

interface NoteMarks {
  /** The first footnote mark each bookmark holds, by the bookmark's name. */
  bookmarked: Map<string, XmlElement>;
  /** The start and end of every bookmark, by its name. */
  ends: Map<string, XmlElement[]>;
  /** The footnotes marked in the text, each once, in the order of their first marks. */
  noteIds: string[];
}

const noteIdOf = (mark: XmlElement) => mark.attrs["w:id"] ?? "";

function noteMarksIn(root: XmlElement): NoteMarks {
  const marks = new Map<string, XmlElement>();
  const ends = new Map<string, XmlElement[]>();
  const noteIds = new Set<string>();
  const open = new Map<string, string>();
  for (const element of walk(root)) {
    const id = element.attrs["w:id"] ?? "";
    const name = element.attrs["w:name"];
    if (element.name === "w:bookmarkStart" && name && !ends.has(name)) {
      open.set(id, name);
      ends.set(name, [element]);
    } else if (element.name === "w:bookmarkEnd") {
      ends.get(open.get(id) ?? "")?.push(element);
      open.delete(id);
    } else if (element.name === "w:footnoteReference") {
      noteIds.add(id);
      for (const each of open.values()) if (!marks.has(each)) marks.set(each, element);
    }
  }
  return { bookmarked: marks, ends, noteIds: [...noteIds] };
}

/** The values of `w:footnotePr` that number a file's footnotes 1, 2, 3… from its start to its end. */
const PLAIN_NUMBERING: Readonly<Record<string, string>> = {
  numFmt: "decimal",
  numStart: "1",
  numRestart: "continuous",
};

const attribute = (element: XmlElement, name: string) =>
  Object.entries(element.attrs).find(([key]) => local(key) === name)?.[1];

const ownMark = (reference: XmlElement) =>
  ["1", "true", "on"].includes(attribute(reference, "customMarkFollows") ?? "");

const numbersPlainly = (root: XmlElement): boolean => {
  for (const element of walk(root)) {
    const name = local(element.name);
    if (name === "footnoteReference" && ownMark(element)) return false;
    if (name !== "footnotePr") continue;
    for (const each of elements(element)) {
      const plain = PLAIN_NUMBERING[local(each.name)];
      if (plain !== undefined && attribute(each, "val") !== plain) return false;
    }
  }
  return true;
};

/**
 * Whether the file's footnotes count 1, 2, 3… from its start to its end. A file whose settings or
 * sections start or restart them elsewhere, or draw them as i, ii or *, has numbers only Word knows;
 * so does one whose settings can't be read.
 */
export async function countsFootnotesPlainly(
  zip: ZipArchive,
  part: string,
  document: WordDocument["root"],
): Promise<boolean> {
  if (!numbersPlainly(document)) return false;
  const name = relationshipOfType(await relationshipsOf(zip, part), "/settings")?.target;
  if (!name || !zip.has(name)) return true;
  try {
    const xml = await zip.readText(name);
    return xml !== undefined && numbersPlainly(parseXml(xml));
  } catch {
    return false;
  }
}

/** A run of the file's with nothing in it but its footnote mark, and the mark's own sign if it has one. */
function markRun(text: string, mark: XmlElement, run: XmlElement): string {
  const look = child(run, "w:rPr");
  const to = ownMark(mark) ? endOf(run) - closeTag(run).length : endOf(mark);
  return `${openTag(text, run)}${look ? sliceOf(text, look) : ""}${text.slice(startOf(mark), to)}${closeTag(run)}`;
}

/** The runs a complex field begins and ends in; null for one whose runs aren't side by side. */
function runsOf(field: Field, parents: ReadonlyMap<XmlElement, XmlElement>) {
  const first = parents.get(field.begin);
  const last = parents.get(field.end);
  const around = first && parents.get(first);
  return first?.name === "w:r" && last?.name === "w:r" && around && around === parents.get(last)
    ? { first, last, around }
    : null;
}

/** Whether a footnote mark can take a field's place: Word opens no file with one in a text box. */
function canHoldMark(field: Field, parents: ReadonlyMap<XmlElement, XmlElement>): boolean {
  for (let at = parents.get(field.begin); at; at = parents.get(at)) {
    if (at.name === "w:txbxContent") return false;
  }
  return field.begin === field.end || runsOf(field, parents) !== null;
}

/**
 * Puts `xml` in a field's place. What stands in its first run before it and in its last run after
 * it stays, and so do the ends of bookmarks and comments between, but for the `moved` ones.
 */
function replaceField(
  text: string,
  field: Field,
  parents: ReadonlyMap<XmlElement, XmlElement>,
  moved: ReadonlySet<XmlElement>,
  xml: string,
): Splice {
  const { begin, end } = field;
  const runs = runsOf(field, parents);
  if (!runs) return { from: startOf(begin), to: endOf(end), text: xml };
  const { first, last, around } = runs;
  const between = elements(around).filter(
    (each) =>
      startOf(each) >= endOf(first) &&
      endOf(each) <= startOf(last) &&
      /(?:Start|End)$/.test(each.name) &&
      !moved.has(each),
  );
  const before = elements(first).some(
    (each) => each.name !== "w:rPr" && endOf(each) <= startOf(begin),
  );
  const after = elements(last).some((each) => startOf(each) >= endOf(end));
  const look = child(last, "w:rPr");
  return {
    from: before ? startOf(begin) : startOf(first),
    to: after ? endOf(end) : endOf(last),
    text: [
      before ? closeTag(first) : "",
      ...between.map((each) => sliceOf(text, each)),
      xml,
      after ? `${openTag(text, last)}${look ? sliceOf(text, look) : ""}` : "",
    ].join(""),
  };
}

/** Writes each footnote's number again where an unlocked `NOTEREF` shows it. */
function renumbered(root: XmlElement, { bookmarked: marks, noteIds }: NoteMarks): Splice[] {
  return readFields(root).flatMap((field) => {
    const mark = field.type === "NOTEREF" && !field.locked && marks.get(field.bookmark ?? "");
    if (!mark) return [];
    return field.result
      .filter((shown) => /^\s*\d+\s*$/.test(textIn(shown)))
      .map((shown, at) => ({
        from: shown.openEnd ?? endOf(shown),
        to: endOf(shown) - closeTag(shown).length,
        text: at === 0 ? String(noteIds.indexOf(noteIdOf(mark)) + 1) : "",
      }));
  });
}

/**
 * Promotes, for each bookmarked footnote mark that is gone, the first surviving `NOTEREF` to it that
 * isn't locked back into a real `<w:footnoteReference>`, returning the updated document XML and the
 * footnote IDs that must stay. When the footnotes marked are others than the file's, or in another
 * order, the numbers its `NOTEREF` fields show are written again.
 * `bodiesOpen`: whether a note whose own mark is gone may keep its text, which nothing in the Note
 * can say belongs to a Folder any more. `renumbers`: whether the numbers shown are 1, 2, 3….
 */
export function repairOrphanedNoteRefs(
  base: { text: string; root: XmlElement },
  nextXml: string,
  takeAnnotationId: () => number,
  { bodiesOpen, renumbers }: { bodiesOpen: boolean; renumbers: boolean },
): { text: string; keptFootnotes: Set<string>; addedFootnotes: number } {
  const keptFootnotes = new Set<string>();
  const was = noteMarksIn(base.root);
  if (was.bookmarked.size === 0) return { text: nextXml, keptFootnotes, addedFootnotes: 0 };

  const root = parseXml(nextXml);
  const now = noteMarksIn(root);
  const orphaned = new Map<string, Field[]>();
  for (const field of readFields(root)) {
    const name = field.type === "NOTEREF" ? field.bookmark : null;
    if (!name || !was.bookmarked.has(name) || now.bookmarked.has(name)) continue;
    orphaned.set(name, [...(orphaned.get(name) ?? []), field]);
  }

  const parents = parentsOf(root);
  const baseParents = parentsOf(base.root);
  const promoted = [...orphaned].flatMap(([name, fields]) => {
    const mark = was.bookmarked.get(name);
    const run = mark && baseParents.get(mark);
    const field = fields.find((each) => !each.locked && canHoldMark(each, parents));
    if (!mark || !run || !field) return [];
    const noteId = noteIdOf(mark);
    if (!bodiesOpen && !now.noteIds.includes(noteId)) return [];
    keptFootnotes.add(noteId);
    const named = fields.length > 1 || now.ends.has(name);
    return [{ name, field, named, xml: markRun(base.text, mark, run) }];
  });

  const moved = new Set(promoted.flatMap(({ name }) => now.ends.get(name) ?? []));
  const splices = promoted.map(({ name, field, named, xml }) =>
    replaceField(
      nextXml,
      field,
      parents,
      moved,
      named ? bookmarked(takeAnnotationId(), name, xml) : xml,
    ),
  );
  for (const each of moved) {
    const at = { from: startOf(each), to: endOf(each), text: "" };
    if (!splices.some(({ from, to }) => from <= at.from && at.to <= to)) splices.push(at);
  }
  const text = applySplices(nextXml, splices);
  const addedFootnotes = [...keptFootnotes].filter((id) => !now.noteIds.includes(id)).length;

  const after = splices.length > 0 ? parseXml(text) : root;
  const marks = splices.length > 0 ? noteMarksIn(after) : now;
  if (!renumbers || marks.noteIds.join() === was.noteIds.join()) {
    return { text, keptFootnotes, addedFootnotes };
  }
  return { text: applySplices(text, renumbered(after, marks)), keptFootnotes, addedFootnotes };
}
