/**
 * Repairs orphaned `NOTEREF` cross-references when a Word round-trip deletes the sentence holding
 * a bookmarked footnote mark while later `NOTEREF` fields still refer to it (#1381): promotes the
 * first surviving `NOTEREF` into the footnote mark (re-bookmarked if more `NOTEREF` fields remain)
 * and keeps the footnote entry alive in `word/footnotes.xml`.
 */
import type { WordDocument } from "../../documents/formats/docxImport";
import { relationshipOfType, relationshipsOf } from "../../documents/formats/officePackage";
import { elements, local, parseXml, walk, type XmlElement } from "../../documents/formats/xml";
import type { ZipArchive } from "../../documents/formats/zip";
import { bookmarked } from "../wordml";

interface BookmarkedNote {
  name: string;
  noteId: string;
  refXml: string;
}

const BOOKMARKED_REF =
  /<w:bookmarkStart\b[^>]*\bw:id="(\d+)"[^>]*\bw:name="([^"]+)"[^>]*\/>(<w:r\b[^>]*>(?:(?!<\/w:r>).)*?<w:footnoteReference\b[^>]*\bw:id="(\d+)"[^>]*\/>(?:(?!<\/w:r>).)*?<\/w:r>)<w:bookmarkEnd\b[^>]*\bw:id="\1"[^>]*\/>/g;

/** Matches a complex field from its begin run through its end run. */
const COMPLEX_FIELD =
  /<w:r\b[^>]*>(?:(?!<\/w:r>).)*?<w:fldChar\b[^>]*\bw:fldCharType="begin"[^>]*\/>(?:(?!<\/w:r>).)*?<\/w:r>(?:(?!<w:fldChar\b[^>]*\bw:fldCharType="begin")[\s\S])*?<w:r\b[^>]*>(?:(?!<\/w:r>).)*?<w:fldChar\b[^>]*\bw:fldCharType="end"[^>]*\/>(?:(?!<\/w:r>).)*?<\/w:r>/g;

const NOTEREF_TARGET = /<w:instrText\b[^>]*>[^<]*\bNOTEREF\s+(\S+)/;

function bookmarkedNotesIn(xml: string): Map<string, BookmarkedNote> {
  const found = new Map<string, BookmarkedNote>();
  for (const match of xml.matchAll(BOOKMARKED_REF)) {
    const name = match[2];
    const refXml = match[3];
    const noteId = match[4];
    if (name && refXml && noteId && !found.has(name)) {
      found.set(name, { name, noteId, refXml });
    }
  }
  return found;
}

/** The footnotes marked in the text, each once, in the order of their first marks. */
const noteIdsIn = (xml: string): string[] => [
  ...new Set(
    [...xml.matchAll(/<w:footnoteReference\b[^>]*\bw:id="(\d+)"/g)].flatMap(
      (match) => match[1] ?? [],
    ),
  ),
];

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

/**
 * Promotes the first surviving `NOTEREF` for each deleted bookmarked footnote mark back into a real
 * `<w:footnoteReference>`, returning the updated document XML and the footnote IDs that must stay.
 * When the footnotes marked are others than the file's, or in another order, the numbers its
 * `NOTEREF` fields show are written again.
 * `bodiesOpen`: whether a note whose own mark is gone may keep its text, which nothing in the Note
 * can say belongs to a Folder any more. `renumbers`: whether the numbers shown are 1, 2, 3….
 */
export function repairOrphanedNoteRefs(
  baseXml: string,
  nextXml: string,
  takeAnnotationId: () => number,
  { bodiesOpen, renumbers }: { bodiesOpen: boolean; renumbers: boolean },
): { text: string; keptFootnotes: Set<string>; addedFootnotes: number } {
  const keptFootnotes = new Set<string>();
  let addedFootnotes = 0;
  const baseBookmarks = bookmarkedNotesIn(baseXml);
  if (baseBookmarks.size === 0) return { text: nextXml, keptFootnotes, addedFootnotes };

  const liveBookmarks = new Set<string>();
  for (const match of nextXml.matchAll(/<w:bookmarkStart\b[^>]*\bw:name="([^"]+)"/g)) {
    if (match[1]) liveBookmarks.add(match[1]);
  }
  const existingNoteIds = new Set(noteIdsIn(nextXml));

  // Group surviving NOTEREF fields whose target bookmark was deleted.
  const orphaned = new Map<string, { start: number; end: number; xml: string }[]>();
  for (const match of nextXml.matchAll(COMPLEX_FIELD)) {
    const target = NOTEREF_TARGET.exec(match[0])?.[1];
    if (!target || liveBookmarks.has(target) || !baseBookmarks.has(target)) continue;
    const list = orphaned.get(target) ?? [];
    list.push({ start: match.index, end: match.index + match[0].length, xml: match[0] });
    orphaned.set(target, list);
  }

  // Promote the first surviving NOTEREF of each orphaned bookmark.
  const replacements: { start: number; end: number; text: string }[] = [];
  for (const [name, fields] of orphaned) {
    const info = baseBookmarks.get(name);
    const first = fields[0];
    if (!info || !first) continue;
    const marked = existingNoteIds.has(info.noteId);
    if (!marked && !bodiesOpen) continue;
    if (!marked && !keptFootnotes.has(info.noteId)) addedFootnotes++;
    keptFootnotes.add(info.noteId);
    const replacement =
      fields.length > 1 ? bookmarked(takeAnnotationId(), name, info.refXml) : info.refXml;
    replacements.push({ start: first.start, end: first.end, text: replacement });
  }
  replacements.sort((a, b) => b.start - a.start);
  let out = nextXml;
  for (const r of replacements) out = out.slice(0, r.start) + r.text + out.slice(r.end);

  const noteIds = noteIdsIn(out);
  if (!renumbers || noteIds.join() === noteIdsIn(baseXml).join()) {
    return { text: out, keptFootnotes, addedFootnotes };
  }

  // Recompute sequential 1-based numbers for every bookmarked footnote and refresh NOTEREF displays.
  const order = new Map(noteIds.map((id, index) => [id, index + 1]));
  const bookmarkNumber = new Map<string, number>();
  for (const [name, info] of bookmarkedNotesIn(out)) {
    const n = order.get(info.noteId);
    if (n !== undefined) bookmarkNumber.set(name, n);
  }
  out = out.replace(COMPLEX_FIELD, (field) => {
    if (/\bw:fldLock="(?:1|true|on)"/i.test(field)) return field;
    const target = NOTEREF_TARGET.exec(field)?.[1];
    const num = target ? bookmarkNumber.get(target) : undefined;
    if (num === undefined) return field;
    const sep = field.indexOf('fldCharType="separate"');
    if (sep < 0) return field;
    let written = false;
    const refreshed = field
      .slice(sep)
      .replace(
        /(<w:t\b[^>]*>)([^<]*)(<\/w:t>)/g,
        (full, open: string, text: string, close: string) => {
          if (!/^\d+$/.test(text.trim())) return full;
          if (!written) {
            written = true;
            return `${open}${num}${close}`;
          }
          return `${open}${close}`;
        },
      );
    return field.slice(0, sep) + refreshed;
  });
  return { text: out, keptFootnotes, addedFootnotes };
}
