import type * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { readWordAtom, wordFingerprint, wordSourceOf } from "../../../shared/wordFiles";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  type CitationFormatRequest,
  FOOTNOTE_NODE,
  type FormattedCitations,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../../api";
import type { WordDocument } from "../../documents/formats/docxImport";
import { descendants } from "../../documents/formats/xml";
import { type ReadOptions, readInlineNodes } from "../../mindText";
import { importedFootnoteText, type WordCitationPlace } from "../../wordCitationPlaces";
import { recordFor } from "../../wordCitationRestore";
import type { WordCitationTracker } from "../wordCitationTracker";
import type { KeptCitationMark } from "./citationRoundTrip";

interface NoteEvent {
  source: string | null;
  changed: boolean;
  node: NodeJSON;
}

export const firstReferenceOf =
  (
    yOf: ReadonlyMap<NodeJSON, Y.XmlElement>,
    options: ReadOptions,
    style: string,
    format: (request: CitationFormatRequest) => Promise<FormattedCitations>,
  ) =>
  async (nodes: readonly NodeJSON[]): Promise<string> => {
    const works = nodes.flatMap((node) => {
      const element = yOf.get(node);
      return element
        ? readInlineNodes([element], options).flatMap((inline) =>
            inline.kind === "citation" ? [inline.work] : [],
          )
        : [];
    });
    if (works.length === 0) return "";
    const result = await format({ style, clusters: [{ works }] });
    return result.clusters[0]?.runs.map((run) => run.text).join("") ?? "";
  };

export function hasNewCitation(
  nodes: readonly NodeJSON[],
  doc: Y.Doc,
  yOf: ReadonlyMap<NodeJSON, Y.XmlElement>,
): boolean {
  return nodes.some((node) => {
    if (node.type === CITATION_NODE) {
      const id = node.attrs?.id;
      const source = typeof id === "string" ? wordSourceOf(doc, id) : null;
      const element = yOf.get(node);
      if (!source || !element || wordFingerprint(element) !== source.f) return true;
    }
    return node.content ? hasNewCitation(node.content, doc, yOf) : false;
  });
}

const comparable = (text: string) =>
  text
    .normalize("NFC")
    .replace(/\s+/gu, "")
    .replace(/[.。]+$/u, "");

const documentIds = (nodes: readonly NodeJSON[]): string[] =>
  nodes.flatMap((node) =>
    typeof node.attrs?.documentId === "string" ? [node.attrs.documentId] : [],
  );

/** Restored note Citations whose back-reference would refer to different earlier notes. */
export async function changedNoteReferences(
  doc: Y.Doc,
  base: WordDocument,
  current: readonly NodeJSON[],
  yOf: ReadonlyMap<NodeJSON, Y.XmlElement>,
  candidates: readonly KeptCitationMark[],
  places: readonly WordCitationPlace[],
  tracker: WordCitationTracker | null,
  fullFirst: (nodes: readonly NodeJSON[]) => Promise<string>,
  withheld: (element: Y.XmlElement) => boolean,
): Promise<Set<NodeJSON>> {
  const byNode = new Map<NodeJSON, KeptCitationMark>();
  for (const candidate of candidates)
    for (const node of candidate.nodes) byNode.set(node, candidate);
  const savedText = new Map<string, string>();

  const events = (nodes: readonly NodeJSON[], original: boolean): NoteEvent[] => {
    const found: NoteEvent[] = [];
    const add = (source: string | null, changed: boolean, node: NodeJSON) =>
      found.push({ source, changed, node });
    const visit = (items: readonly NodeJSON[]) => {
      for (const node of items) {
        if (node.type === FOOTNOTE_NODE) {
          const source = typeof node.attrs?.source === "string" ? node.attrs.source : null;
          const words = importedFootnoteText(node);
          if (original && source) savedText.set(source, words);
          const id = node.attrs?.id;
          const saved = typeof id === "string" ? wordSourceOf(doc, id) : null;
          const element = yOf.get(node);
          const changed =
            !original &&
            (!source ||
              savedText.get(source) !== words ||
              (saved && element
                ? wordFingerprint(element) !== saved.f || withheld(element)
                : false));
          add(source, !!changed, node);
          continue;
        }
        if (node.type === CALCULATED_FIGURE_NODE) {
          add(null, !original, node);
          continue;
        }
        if (node.type === CITATION_NODE) {
          const candidate = byNode.get(node);
          if (!candidate) add(null, true, node);
          else if (candidate.kind === "footnote" && candidate.nodes[0] === node)
            add(candidate.source, false, node);
          continue;
        }
        if (node.type === WORD_ATOM_NODE || node.type === WORD_BLOCK_NODE) {
          const atom = readWordAtom(node.attrs ?? {});
          if (atom.kind === "footnote" || atom.kind === "endnote") {
            add(atom.source, !original && !atom.source, node);
          } else if (atom.source) {
            const xml = base.places.get(atom.source);
            if (xml)
              for (const ref of [
                ...descendants(xml, "w:footnoteReference"),
                ...descendants(xml, "w:endnoteReference"),
              ].sort((a, b) => (a.start ?? 0) - (b.start ?? 0))) {
                add(base.places.placeOf(ref), false, node);
              }
          }
          continue;
        }
        if (node.content) visit(node.content);
      }
    };
    visit(nodes);
    return found;
  };

  const before = events(base.structure.blocks, true);
  const now = events(current, false);
  const records = tracker?.lookup(
    places.flatMap((place) => (place.bookmark ? [place.bookmark] : [])),
  );
  const documents = new Map<string, string[]>();
  for (const place of places) {
    const found = place.bookmark ? records?.get(place.bookmark) : undefined;
    const record = found && recordFor(place, found)?.record;
    if (record)
      documents.set(
        place.source,
        record.citations.flatMap((citation) => (citation.documentId ? [citation.documentId] : [])),
      );
  }
  for (const candidate of candidates)
    if (!documents.has(candidate.source))
      documents.set(candidate.source, documentIds(candidate.nodes));
  const originalIndex = new Map(
    before.flatMap((event, index) => (event.source ? [[event.source, index] as const] : [])),
  );
  const firstDocument = new Map<string, number>();
  for (const [index, event] of before.entries()) {
    for (const id of documents.get(event.source ?? "") ?? [])
      if (!firstDocument.has(id)) firstDocument.set(id, index);
  }
  const textOf = new Map(places.map((place) => [place.source, place.text]));
  const changed = new Set<NodeJSON>();
  let earlierChanged = false;
  for (const [index, event] of now.entries()) {
    const candidate = byNode.get(event.node);
    if (candidate?.kind === "footnote") {
      const at = originalIndex.get(candidate.source);
      const repeated =
        at !== undefined &&
        (documents.get(candidate.source) ?? []).some((id) => (firstDocument.get(id) ?? at) < at);
      if (repeated && (at !== index || earlierChanged)) {
        const full = comparable(await fullFirst(candidate.nodes));
        if (!full || !comparable(textOf.get(candidate.source) ?? "").includes(full))
          changed.add(event.node);
      }
    }
    earlierChanged ||= event.changed || event.source !== before[index]?.source;
  }
  return changed;
}
