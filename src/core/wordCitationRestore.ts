/**
 * Restoring IncarnaMind Citations when a Word file it saved is opened again (#109).
 *
 * Resolution rules:
 * - A footnote or `NOTEREF` wrapped in a known `_im_<16 hex>` bookmark restores when
 *   its footnote text matches the exported text character for character; an edited
 *   footnote, one edited with tracked changes on too, keeps its words and counts as changed.
 *   A `NOTEREF` whose footnote is gone restores too: its own record says what it cites.
 * - A Citation comes back with what was said of its sentence only on the sentence it was saved on.
 * - Of several marks with one bookmark's name, copied by some program, only those on a sentence
 *   the bookmark was saved on restore; the others count as changed.
 * - A mark naming a Document the new Note may not read, for one of its Citations or their
 *   verdicts, stays the footnote it is, all of it, and counts as out of reach.
 * - An unknown `_im_<16 hex>` bookmark around a footnote or `NOTEREF` stays as is and
 *   counts as unknown (no local record on this computer).
 * - A footnote or `NOTEREF` without its own `_im_*` bookmark stays as is, even with the
 *   same text: a match alone would give its sentence the check of another one.
 * - A `_im_*` mark inside a tracked change that is kept as is, or around one, stays that atom and
 *   counts as tracked.
 * - The Citations of marks the file was saved with and no longer holds are counted as gone, by the
 *   record of that one save (./exports/wordCitationFile), or not at all.
 */
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import type { NodeJSON } from "../shared/blockJson";
import { type Recheck, recheckCitations } from "../shared/noteBlocks";
import { wordImportDone, wordSourceOf } from "../shared/wordFiles";
import { BLOCK_ID_ATTRIBUTE, CITATION_NODE, type CitationAttributes, FOOTNOTE_NODE } from "./api";
import type { WordDocument, WordStructure } from "./documents/formats/docxImport";
import { citationFileIdOf } from "./exports/wordCitationFile";
import {
  lookupWordCitations,
  marksOfSavedFile,
  type StoredWordCitationRow,
} from "./exports/wordCitationMarks";
import type { Logger } from "./logger";
import type { Database } from "./storage";
import {
  withoutJudgement,
  withoutOldVerdict,
  withStandingJudgements,
} from "./wordCitationJudgement";
import { type WordCitationPlace, wordCitationPlaces } from "./wordCitationPlaces";

/** What an import has written into its Note so far. */
export interface WrittenBlocks {
  /** How many of the file's top-level Blocks. */
  blocks: number;
  /** How many Citations each mark came back as, by its place in the file. */
  citations: ReadonlyMap<string, number>;
}

export function writtenBlocksOf(blocks: Y.XmlFragment): WrittenBlocks {
  const citations = new Map<string, number>();
  const { doc } = blocks;
  if (!doc) return { blocks: 0, citations };
  const collect = (node: Y.XmlElement | Y.XmlFragment) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.nodeName === CITATION_NODE && child.getAttribute(BLOCK_ID_ATTRIBUTE);
      const source = typeof id === "string" ? wordSourceOf(doc, id)?.n : undefined;
      if (source !== undefined) citations.set(source, (citations.get(source) ?? 0) + 1);
      collect(child);
    }
  };
  collect(blocks);
  return { blocks: wordImportDone(doc), citations };
}

/** What the Note being made may read, as it stands whenever it is asked. */
export interface CitationReach {
  mayRead(documentId: string): boolean;
  /** Whether it may read every Document there is. */
  readsAll(): boolean;
  /** What the Note already holds of the file, when its import goes on after a stop. */
  written(): WrittenBlocks;
  recheck: Recheck;
}

/** A mark whose Citations came back, to put back as it was should the Note no longer read them. */
interface RestoredMark {
  node: NodeJSON;
  source: string;
  ids: string[];
  documents: string[];
}

export interface RestoredCitations {
  count: number;
  /**
   * The Blocks with every restored mark that names a Document now out of reach the note it was in
   * the file again, and the structure's report and sources with them.
   */
  withinReach(blocks: NodeJSON[]): NodeJSON[];
}

const NONE: RestoredCitations = { count: 0, withinReach: (blocks) => blocks };

const documentsOf = (citations: readonly CitationAttributes[]): string[] => [
  ...new Set(
    citations.flatMap(({ documentId, verdictDocuments }) =>
      [documentId, ...(verdictDocuments ?? [])].filter((id): id is string => !!id),
    ),
  ),
];

const nodesOf = (nodes: readonly NodeJSON[], into = new Set<NodeJSON>()): Set<NodeJSON> => {
  for (const node of nodes) {
    into.add(node);
    if (node.content) nodesOf(node.content, into);
  }
  return into;
};

/** The record a mark is of: the one of its sentence, or the newest, of those its text matches. */
export function recordFor(
  place: WordCitationPlace,
  records: readonly StoredWordCitationRow[],
): { record: StoredWordCitationRow; sameSentence: boolean } | null {
  const fitting = records.filter(
    ({ expectedText }) => place.text === undefined || place.text === expectedText,
  );
  const [newest] = fitting;
  if (!newest) return null;
  const savedOn = (sentence: string) =>
    fitting.find(({ sentences }) => sentences.includes(sentence));
  const saved = savedOn(place.sentence()) ?? savedOn(place.earlierSentence());
  return { record: saved ?? newest, sameSentence: saved !== undefined };
}

/** Counts `by` restored marks as the footnotes or fields they were, or no longer. */
function countNotes(structure: WordStructure, node: NodeJSON, by: 1 | -1) {
  const { report } = structure;
  if (node.type === FOOTNOTE_NODE) {
    report.footnotes = Math.max(0, (report.footnotes ?? 0) + by);
    return;
  }
  const left = (report.kept.field ?? 0) + by;
  if (left > 0) report.kept.field = left;
  else delete report.kept.field;
}

/**
 * Resolves IncarnaMind Citation bookmarks inside `wordDoc.structure` in place,
 * updating `blocks`, `sources`, and `report`.
 */
function restoreWordCitations(
  wordDoc: WordDocument,
  fileId: string | null,
  db: Database,
  reach: CitationReach,
): RestoredCitations {
  const { places, tracked } = wordCitationPlaces(wordDoc);
  const marks = places.filter((place) => place.bookmark !== null);
  const saved = marksOfSavedFile(db, fileId);
  if (marks.length === 0 && tracked.size === 0 && saved.length === 0) return NONE;

  const { structure } = wordDoc;
  const named = new Map<string, number>();
  for (const { bookmark } of marks) {
    if (bookmark !== null) named.set(bookmark, (named.get(bookmark) ?? 0) + 1);
  }
  const known = lookupWordCitations(db, [...named.keys(), ...tracked]);
  const counts = { restored: 0, changed: 0, unknown: 0, outOfReach: 0, tracked: tracked.size };
  const toRestore = new Map<NodeJSON, RestoredMark & { citations: CitationAttributes[] }>();

  const readsAll = reach.readsAll();
  const written = reach.written();
  const inNote = nodesOf(structure.blocks.slice(0, written.blocks));
  for (const place of marks) {
    const cameBack = inNote.has(place.node) ? (written.citations.get(place.source) ?? 0) : 0;
    if (cameBack > 0) {
      counts.restored += cameBack;
      countNotes(structure, place.node, -1);
      continue;
    }
    const records = known.get(place.bookmark ?? "");
    if (!records) {
      counts.unknown++;
      continue;
    }
    const match = recordFor(place, records);
    if (!match || (!match.sameSentence && (named.get(place.bookmark ?? "") ?? 0) > 1)) {
      counts.changed++;
      continue;
    }
    const citations = match.record.citations.map((citation) =>
      match.sameSentence ? withoutOldVerdict(citation, readsAll) : withoutJudgement(citation),
    );
    const documents = documentsOf(citations);
    if (inNote.has(place.node) || !documents.every(reach.mayRead)) {
      counts.outOfReach++;
      continue;
    }
    toRestore.set(place.node, {
      node: place.node,
      source: place.source,
      ids: citations.map(() => randomUUID()),
      documents,
      citations,
    });
    counts.restored += citations.length;
  }

  const rewrite = (nodes: NodeJSON[]): NodeJSON[] =>
    nodes.flatMap((node): NodeJSON[] => {
      const match = toRestore.get(node);
      if (!match) return [node.content ? { ...node, content: rewrite(node.content) } : node];
      const oldId = node.attrs?.[BLOCK_ID_ATTRIBUTE];
      if (typeof oldId === "string") structure.sources.delete(oldId);
      countNotes(structure, node, -1);
      return match.citations.map((citation, index) => {
        const id = match.ids[index] ?? randomUUID();
        const p = match.citations.length === 1 ? {} : { p: `${index}/${match.citations.length}` };
        structure.sources.set(id, { n: match.source, ...p });
        return { type: CITATION_NODE, attrs: { ...citation, id } };
      });
    });
  if (toRestore.size > 0) structure.blocks = rewrite(structure.blocks);

  const gone = saved.filter((bookmark) => !named.has(bookmark) && !tracked.has(bookmark));
  const missing = [...lookupWordCitations(db, gone).values()].reduce(
    (sum, [newest]) => sum + (newest?.citations.length ?? 0),
    0,
  );
  const said = missing > 0 ? { ...counts, missing } : counts;
  if (Object.values(said).some((count) => count > 0)) structure.report.citations = said;

  const byId = new Map<unknown, RestoredMark>();
  for (const mark of toRestore.values()) for (const id of mark.ids) byId.set(id, mark);
  return {
    count: counts.restored,
    withinReach(blocks) {
      const reads = new Map<string, boolean>();
      const mayRead = (documentId: string) => {
        const may = reads.get(documentId) ?? reach.mayRead(documentId);
        reads.set(documentId, may);
        return may;
      };
      const readsAllNow = reach.readsAll();
      const putBack = (nodes: NodeJSON[]): NodeJSON[] =>
        nodes.flatMap((node): NodeJSON[] => {
          const id = node.type === CITATION_NODE ? node.attrs?.[BLOCK_ID_ATTRIBUTE] : null;
          const mark = id ? byId.get(id) : undefined;
          if (!mark) return [node.content ? { ...node, content: putBack(node.content) } : node];
          if (mark.documents.every(mayRead)) {
            const attrs = withoutOldVerdict(
              node.attrs as unknown as CitationAttributes,
              readsAllNow,
            );
            return [{ ...node, attrs: { ...attrs } }];
          }
          structure.sources.delete(String(id));
          if (id !== mark.ids[0]) return [];
          const oldId = mark.node.attrs?.[BLOCK_ID_ATTRIBUTE];
          if (typeof oldId === "string") structure.sources.set(oldId, { n: mark.source });
          countNotes(structure, mark.node, 1);
          const citations = structure.report.citations;
          if (citations) {
            structure.report.citations = {
              ...citations,
              restored: citations.restored - mark.ids.length,
              outOfReach: citations.outOfReach + 1,
            };
          }
          return [mark.node];
        });
      return byId.size === 0 ? blocks : putBack(blocks);
    },
  };
}

/**
 * Restores a file's Citations (`restoreWordCitations`), each checked again against the Library.
 * `bytes`: the file as it was read, for the id it may carry.
 */
export async function restoreCheckedCitations(
  wordDoc: WordDocument,
  bytes: Uint8Array,
  db: Database,
  log: Logger,
  reach: CitationReach,
): Promise<RestoredCitations> {
  const { structure } = wordDoc;
  const fileId = await citationFileIdOf(bytes).catch((error: unknown) => {
    log.warn("word.import.citationFileNotRead", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return null;
  });
  const restored = restoreWordCitations(wordDoc, fileId, db, reach);
  if (restored.count > 0) {
    const rechecked = await recheckCitations(structure.blocks, reach.recheck);
    structure.blocks = withStandingJudgements(structure.blocks, rechecked);
  }
  return restored;
}
