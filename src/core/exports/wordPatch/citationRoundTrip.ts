/**
 * Round-tripping restored Citations through `wordPatch` (#109).
 *
 * An untouched restored `CITATION_NODE` keeps its original Word XML mark
 * (`w:footnoteReference` or `NOTEREF` field) via ephemeral attributes on the
 * in-memory `current` tree, so unchanged files export byte for byte. Any edited,
 * split or copied Citation falls through to `DocxWriter`. On export, every kept
 * mark also records a row for the exporting Note so deleting the original Note
 * for good never orphans marks the new Note still carries.
 */
import type * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { readWordAtom, wordFingerprint, wordSourceOf } from "../../../shared/wordFiles";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  type CitationAttributes,
  FOOTNOTE_NODE,
  IMAGE_NODE,
  PAGE_BREAK_NODE,
  WORD_ATOM_NODE,
  type WordAtomKind,
} from "../../api";
import { kindAt, type WordDocument } from "../../documents/formats/docxImport";
import { type WordCitationPlace, wordCitationPlaces } from "../../wordCitationPlaces";
import type { WordCitationTracker } from "../wordCitationTracker";
import type { AtomPlan } from "./atoms";
import { changedNoteReferences } from "./noteOrder";

export const KEPT_CITATION_SOURCE = "__wordCitationSource";
export const KEPT_CITATION_KIND = "__wordCitationKind";
export const KEPT_CITATION_COLLAPSED = "__wordCitationCollapsed";

export const keptCitationSource = (node: NodeJSON): string | null =>
  typeof node.attrs?.[KEPT_CITATION_SOURCE] === "string" && node.attrs[KEPT_CITATION_SOURCE] !== ""
    ? node.attrs[KEPT_CITATION_SOURCE]
    : null;

export const keptCitationKind = (node: NodeJSON): "field" | "footnote" =>
  node.attrs?.[KEPT_CITATION_KIND] === "field" ? "field" : "footnote";

export const isCollapsedCitation = (node: NodeJSON): boolean =>
  node.type === CITATION_NODE && node.attrs?.[KEPT_CITATION_COLLAPSED] === true;

const SOURCED: ReadonlySet<string> = new Set([IMAGE_NODE, FOOTNOTE_NODE, PAGE_BREAK_NODE]);

/** Where a node kept from the document came from: an atom's, imported picture's, note's, page break's or restored Citation's. */
export function sourceOf(node: NodeJSON): string | null {
  if (node.type === WORD_ATOM_NODE) return readWordAtom(node.attrs ?? {}).source;
  if (node.type === CITATION_NODE) return keptCitationSource(node);
  if (SOURCED.has(node.type)) {
    const source = node.attrs?.source;
    return typeof source === "string" && source !== "" ? source : null;
  }
  return null;
}

/** What a node with a source is, as what is kept as is is written once (`AtomPlan`). */
export function keptKindOf(node: NodeJSON): WordAtomKind {
  if (node.type === IMAGE_NODE) return "picture";
  if (node.type === PAGE_BREAK_NODE) return "pageBreak";
  if (node.type === FOOTNOTE_NODE) return node.attrs?.endnote === true ? "endnote" : "footnote";
  if (node.type === CITATION_NODE) return keptCitationKind(node);
  return readWordAtom(node.attrs ?? {}).kind;
}

export interface KeptCitationMark {
  source: string;
  kind: "footnote" | "field";
  nodes: NodeJSON[];
}

const PART_RE = /^(\d+)\/(\d+)$/;

/**
 * Annotates untouched restored `CITATION_NODE`s in `current` so `AtomPlan`,
 * `notesSplices`, and `DocumentPatch` keep their original XML marks byte for byte.
 * Also returns paragraphs to rewrite: those whose Citation lost its own bookmark, so it gets
 * another and comes back; those whose `NOTEREF` Citation lost its target footnote or that
 * footnote's bookmark, so no dangling `NOTEREF` stays in the file; a back-reference whose earlier
 * notes changed; and with Citations `listed` at the end, all that hold one.
 */
export async function annotateKeptCitations(
  doc: Y.Doc,
  base: WordDocument,
  current: readonly NodeJSON[],
  yOf: ReadonlyMap<NodeJSON, Y.XmlElement>,
  rewriteAll: boolean,
  noteStyle: boolean,
  tracker: WordCitationTracker | null,
  fullFirst: (nodes: readonly NodeJSON[]) => Promise<string>,
  withheld: (element: Y.XmlElement) => boolean,
): Promise<{ kept: KeptCitationMark[]; forceRewrite: Set<NodeJSON>; expandedReferences: boolean }> {
  const candidates: (KeptCitationMark & { owner: NodeJSON | null })[] = [];
  const keptFootnoteSources = new Set<string>();
  const keptBookmarks = new Set<string>();

  const intact = (node: NodeJSON) => {
    if (node.type !== CITATION_NODE) return null;
    const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
    if (typeof id !== "string") return null;
    const source = wordSourceOf(doc, id);
    const element = yOf.get(node);
    if (!source || !element || wordFingerprint(element) !== source.f) return null;
    const place = base.places.get(source.n);
    const kind: "footnote" | "field" | null =
      place?.name === "w:footnoteReference"
        ? "footnote"
        : kindAt(base, source.n, "field")
          ? "field"
          : null;
    return kind ? { source, kind } : null;
  };

  const scan = (nodes: readonly NodeJSON[], owner: NodeJSON | null) => {
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];
      if (!node) continue;
      if (node.type !== CITATION_NODE) {
        const atom = node.type === WORD_ATOM_NODE ? readWordAtom(node.attrs ?? {}) : null;
        if (atom?.kind === "bookmark" && atom.source) keptBookmarks.add(atom.source);
        const nextOwner = node.type === "paragraph" || node.type === "heading" ? node : owner;
        if (node.content) scan(node.content, nextOwner);
        continue;
      }
      const first = intact(node);
      if (!first) continue;
      if (!first.source.p) {
        candidates.push({ source: first.source.n, kind: first.kind, nodes: [node], owner });
        if (first.kind === "footnote") keptFootnoteSources.add(first.source.n);
        continue;
      }
      const parsed = PART_RE.exec(first.source.p);
      if (!parsed || Number(parsed[1]) !== 0) continue;
      const total = Number(parsed[2]);
      if (total < 2 || index + total > nodes.length) continue;
      const group: NodeJSON[] = [node];
      let whole = true;
      for (let part = 1; part < total; part++) {
        const sibling = nodes[index + part];
        const info = sibling ? intact(sibling) : null;
        if (
          !sibling ||
          !info ||
          info.source.n !== first.source.n ||
          info.source.p !== `${part}/${total}`
        ) {
          whole = false;
          break;
        }
        group.push(sibling);
      }
      if (!whole) continue;
      candidates.push({ source: first.source.n, kind: first.kind, nodes: group, owner });
      if (first.kind === "footnote") keptFootnoteSources.add(first.source.n);
      index += total - 1;
    }
  };
  scan(current, null);
  const forceRewrite = new Set<NodeJSON>();
  if (candidates.length === 0) return { kept: [], forceRewrite, expandedReferences: false };

  if (rewriteAll) {
    for (const { owner } of candidates) if (owner) forceRewrite.add(owner);
    return { kept: [], forceRewrite, expandedReferences: false };
  }

  const { places, footnoteOf, boundsOf } = wordCitationPlaces(base);
  const placeOf = new Map(places.map((place) => [place.source, place]));
  const changedReferences = noteStyle
    ? await changedNoteReferences(
        doc,
        base,
        current,
        yOf,
        candidates,
        places,
        tracker,
        fullFirst,
        withheld,
      )
    : new Set<NodeJSON>();
  for (const candidate of candidates) {
    if (candidate.nodes.some((node) => changedReferences.has(node))) {
      keptFootnoteSources.delete(candidate.source);
    }
  }
  const bookmarkKept = (name: string | null | undefined) =>
    typeof name === "string" &&
    (boundsOf.get(name)?.every((atom) => keptBookmarks.has(atom)) ?? false);
  const marked = (place: WordCitationPlace | undefined) =>
    place !== undefined && bookmarkKept(place.bookmark);
  const kept: KeptCitationMark[] = [];
  for (const candidate of candidates) {
    const place = placeOf.get(candidate.source);
    // A NOTEREF stays kept only while the footnote it refers to and its bookmark are (no dangling NOTEREF).
    const target = footnoteOf.get(place?.refersTo ?? "");
    const refers =
      candidate.kind === "footnote" ||
      (target !== undefined &&
        keptFootnoteSources.has(target.source) &&
        marked(target) &&
        bookmarkKept(place?.refersTo));
    if (!marked(place) || !refers || candidate.nodes.some((node) => changedReferences.has(node))) {
      if (candidate.owner) forceRewrite.add(candidate.owner);
      continue;
    }
    const [lead, ...rest] = candidate.nodes;
    if (!lead) continue;
    lead.attrs = {
      ...lead.attrs,
      [KEPT_CITATION_SOURCE]: candidate.source,
      [KEPT_CITATION_KIND]: candidate.kind,
    };
    for (const sibling of rest) {
      sibling.attrs = { ...sibling.attrs, [KEPT_CITATION_COLLAPSED]: true };
    }
    kept.push(candidate);
  }
  return { kept, forceRewrite, expandedReferences: changedReferences.size > 0 };
}

function citationAttrsOf(node: NodeJSON): CitationAttributes {
  const {
    [KEPT_CITATION_SOURCE]: _s,
    [KEPT_CITATION_KIND]: _k,
    [KEPT_CITATION_COLLAPSED]: _c,
    ...rest
  } = node.attrs ?? {};
  return rest as unknown as CitationAttributes;
}

/** Ensures the exporting Note owns rows in SQLite for every kept `_im_*` mark it writes back. */
export function recordKeptCitationBookmarks(
  base: WordDocument,
  kept: readonly KeptCitationMark[],
  plan: AtomPlan,
  tracker: WordCitationTracker,
): void {
  if (kept.length === 0) return;
  const placeOf = new Map(
    wordCitationPlaces(base).places.map((place) => [place.source, place] as const),
  );
  for (const mark of kept) {
    if (!plan.written(mark.source)) continue;
    const { bookmark, text } = placeOf.get(mark.source) ?? {};
    if (!bookmark || typeof text !== "string") continue;
    tracker.keepExisting(bookmark, text, mark.nodes.map(citationAttrsOf));
  }
}
