/**
 * Restoring IncarnaMind Citations when a Word file it saved is opened again (#109).
 *
 * Resolution rules:
 * - A footnote or `NOTEREF` wrapped in a known `_im_<16 hex>` bookmark restores when
 *   its footnote text matches the exported text character for character; an edited
 *   footnote, one edited with tracked changes on too, keeps its words and counts as changed,
 *   and so does a `NOTEREF` whose footnote is gone.
 * - A mark naming a Document the new Note may not read, for one of its Citations or their
 *   verdicts, stays the footnote it is, all of it, and counts as out of reach.
 * - An unknown `_im_<16 hex>` bookmark around a footnote or `NOTEREF` stays as is and
 *   counts as unknown (no local record on this computer).
 * - A footnote or `NOTEREF` without its own `_im_*` bookmark stays as is, even with the
 *   same text: a match alone would give its sentence the check of another one.
 * - A `_im_*` mark inside a tracked insertion (`w:ins`) stays the kept tracked-change
 *   atom and counts as tracked.
 */
import { randomUUID } from "node:crypto";
import type { NodeJSON } from "../shared/blockJson";
import { readWordAtom, wordAtomText } from "../shared/wordFiles";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  type CitationAttributes,
  FOOTNOTE_NODE,
  WORD_ATOM_NODE,
} from "./api";
import type { WordDocument } from "./documents/formats/docxImport";
import { descendants, textOf as xmlTextOf } from "./documents/formats/xml";
import {
  isCitationBookmark,
  lookupWordCitations,
  normalizeCitationBookmark,
  normalizeWordFootnoteText,
} from "./exports/wordCitationMarks";
import type { Database } from "./storage";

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

interface FootnoteCandidate {
  kind: "footnote";
  node: NodeJSON;
  source: string;
  imBookmark: string | null;
  refBookmarks: string[];
  /** Null for a note a footnote can't hold, such as one with tracked changes in it. */
  text: string | null;
}

interface NoterefCandidate {
  kind: "noteref";
  node: NodeJSON;
  source: string;
  imBookmark: string | null;
  targetRef: string | null;
}

type Candidate = FootnoteCandidate | NoterefCandidate;

/** Counts `_im_*` citation marks nested inside a kept `w:ins` tracked-change atom. */
function trackedMarksInInsertion(wordDoc: WordDocument, source: string): number {
  const insertion = wordDoc.places.get(source);
  if (insertion?.name !== "w:ins") return 0;
  const hasFootnotes =
    descendants(insertion, "w:footnoteReference").length > 0 ||
    descendants(insertion, "w:instrText").some((el) => NOTEREF_RE.test(xmlTextOf(el))) ||
    descendants(insertion, "w:fldSimple").some((el) => NOTEREF_RE.test(el.attrs["w:instr"] ?? ""));
  if (!hasFootnotes) return 0;
  const seen = new Set<string>();
  for (const start of descendants(insertion, "w:bookmarkStart")) {
    const name = start.attrs["w:name"];
    if (name && isCitationBookmark(name)) seen.add(normalizeCitationBookmark(name));
  }
  return seen.size;
}

function collectCandidates(wordDoc: WordDocument): {
  candidates: Candidate[];
  tracked: number;
} {
  const candidates: Candidate[] = [];
  let tracked = 0;
  const open: { id: string; name: string }[] = [];

  const footnote = (node: NodeJSON, source: string, text: string | null): FootnoteCandidate => {
    const im = open.findLast((entry) => isCitationBookmark(entry.name));
    return {
      kind: "footnote",
      node,
      source,
      imBookmark: im ? normalizeCitationBookmark(im.name) : null,
      refBookmarks: open
        .filter((entry) => !isCitationBookmark(entry.name))
        .map((entry) => entry.name),
      text,
    };
  };

  const visit = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      if (node.type === WORD_ATOM_NODE) {
        const atom = readWordAtom(node.attrs ?? {});
        if (atom.kind === "bookmark" && atom.source) {
          const el = wordDoc.places.get(atom.source);
          const id = el?.attrs["w:id"];
          if (el?.name === "w:bookmarkStart" && id !== undefined) {
            const name = el.attrs["w:name"];
            if (name) open.push({ id, name });
          } else if (el?.name === "w:bookmarkEnd" && id !== undefined) {
            const at = open.findLastIndex((entry) => entry.id === id);
            if (at >= 0) open.splice(at, 1);
          }
          continue;
        }
        if (atom.kind === "field" && atom.info?.field === "NOTEREF" && atom.source) {
          const im = open.findLast((entry) => isCitationBookmark(entry.name));
          candidates.push({
            kind: "noteref",
            node,
            source: atom.source,
            imBookmark: im ? normalizeCitationBookmark(im.name) : null,
            targetRef: noterefTargetBookmark(wordDoc, atom.source),
          });
          continue;
        }
        if (atom.kind === "footnote" && atom.source) {
          candidates.push(footnote(node, atom.source, null));
        }
        if (atom.kind === "insertion" && atom.source) {
          tracked += trackedMarksInInsertion(wordDoc, atom.source);
        }
        continue;
      }
      if (node.type === FOOTNOTE_NODE && node.attrs?.endnote !== true) {
        const source = typeof node.attrs?.source === "string" ? node.attrs.source : null;
        if (source) candidates.push(footnote(node, source, importedFootnoteText(node)));
        continue;
      }
      if (node.content) visit(node.content);
    }
  };
  visit(wordDoc.structure.blocks);
  return { candidates, tracked };
}

/**
 * Resolves IncarnaMind Citation bookmarks inside `wordDoc.structure` in place,
 * updating `blocks`, `sources`, and `report`. `mayRead` says whether the Note being made may
 * read a Document. Returns how many Citations were restored.
 */
export function restoreWordCitations(
  wordDoc: WordDocument,
  db: Database,
  mayRead: (documentId: string) => boolean,
): number {
  const { candidates, tracked } = collectCandidates(wordDoc);
  const bookmarks = candidates.flatMap((each) => (each.imBookmark ? [each.imBookmark] : []));
  if (bookmarks.length === 0 && tracked === 0) return 0;

  const known = lookupWordCitations(db, bookmarks);
  const refTargetText = new Map<string, string | null>();
  for (const candidate of candidates) {
    if (candidate.kind !== "footnote") continue;
    for (const ref of candidate.refBookmarks) {
      refTargetText.set(ref.toLowerCase(), candidate.text);
    }
  }

  let restored = 0;
  let changed = 0;
  let unknown = 0;
  let outOfReach = 0;
  const toRestore = new Map<NodeJSON, { source: string; citations: CitationAttributes[] }>();
  const readable = ({ documentId, verdictDocuments }: CitationAttributes) =>
    [documentId, ...(verdictDocuments ?? [])].every((id) => !id || mayRead(id));

  for (const candidate of candidates) {
    if (!candidate.imBookmark) continue;
    const row = known.get(candidate.imBookmark);
    if (!row) {
      unknown++;
      continue;
    }
    const text =
      candidate.kind === "footnote"
        ? candidate.text
        : refTargetText.get(candidate.targetRef?.toLowerCase() ?? "");
    if (text !== row.expectedText) {
      changed++;
      continue;
    }
    if (!row.citations.every(readable)) {
      outOfReach++;
      continue;
    }
    toRestore.set(candidate.node, { source: candidate.source, citations: row.citations });
    restored += row.citations.length;
  }

  let restoredFootnotes = 0;
  let restoredNoterefs = 0;
  if (toRestore.size > 0) {
    const rewrite = (nodes: NodeJSON[]): NodeJSON[] =>
      nodes.flatMap((node): NodeJSON[] => {
        const match = toRestore.get(node);
        if (match) {
          if (node.type === FOOTNOTE_NODE) {
            restoredFootnotes++;
            const oldId = node.attrs?.[BLOCK_ID_ATTRIBUTE];
            if (typeof oldId === "string") wordDoc.structure.sources.delete(oldId);
          } else {
            restoredNoterefs++;
          }
          const total = match.citations.length;
          return match.citations.map((citation, index) => {
            const id = randomUUID();
            wordDoc.structure.sources.set(
              id,
              total === 1 ? { n: match.source } : { n: match.source, p: `${index}/${total}` },
            );
            return { type: CITATION_NODE, attrs: { ...citation, id } };
          });
        }
        if (!node.content) return [node];
        return [{ ...node, content: rewrite(node.content) }];
      });
    wordDoc.structure.blocks = rewrite(wordDoc.structure.blocks);
  }

  const { report } = wordDoc.structure;
  if (restoredFootnotes > 0 && report.footnotes !== undefined) {
    report.footnotes = Math.max(0, report.footnotes - restoredFootnotes);
  }
  if (restoredNoterefs > 0 && report.kept.field !== undefined) {
    const left = report.kept.field - restoredNoterefs;
    if (left > 0) report.kept.field = left;
    else delete report.kept.field;
  }
  if (restored > 0 || changed > 0 || unknown > 0 || outOfReach > 0 || tracked > 0) {
    report.citations = { restored, changed, unknown, outOfReach, tracked };
  }
  return restored;
}
