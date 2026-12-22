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
import { importedFootnoteText, noterefTargetBookmark } from "../../wordCitationRestore";
import {
  isCitationBookmark,
  normalizeCitationBookmark,
  type WordCitationTracker,
} from "../wordCitationMarks";
import type { AtomPlan } from "./atoms";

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

interface BaseMarkInfo {
  imBookmark: string | null;
  refBookmarks: string[];
  expectedText: string | null;
}

/** Indexes each footnote / NOTEREF XML source in `base` to its `_im_*` bookmark and footnote text. */
function indexBaseMarks(base: WordDocument): {
  marks: Map<string, BaseMarkInfo>;
  refToFootnoteSource: Map<string, string>;
  /** Each bookmark's start and end, by its name in lower case. */
  refBookmarkAtoms: Map<string, string[]>;
} {
  const marks = new Map<string, BaseMarkInfo>();
  const refToFootnoteSource = new Map<string, string>();
  const refBookmarkAtoms = new Map<string, string[]>();
  const refText = new Map<string, string>();
  const noterefs: { source: string; imBookmark: string | null; targetRef: string | null }[] = [];
  const open: { id: string; name: string }[] = [];

  const visit = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      if (node.type === WORD_ATOM_NODE) {
        const atom = readWordAtom(node.attrs ?? {});
        if (atom.kind === "bookmark" && atom.source) {
          const el = base.places.get(atom.source);
          const id = el?.attrs["w:id"];
          if (el?.name === "w:bookmarkStart" && id !== undefined) {
            const name = el.attrs["w:name"];
            if (name) {
              open.push({ id, name });
              refBookmarkAtoms.set(name.toLowerCase(), [atom.source]);
            }
          } else if (el?.name === "w:bookmarkEnd" && id !== undefined) {
            const at = open.findLastIndex((entry) => entry.id === id);
            const [closed] = at >= 0 ? open.splice(at, 1) : [];
            if (closed) refBookmarkAtoms.get(closed.name.toLowerCase())?.push(atom.source);
          }
        } else if (atom.kind === "field" && atom.info?.field === "NOTEREF" && atom.source) {
          const im = open.findLast((entry) => isCitationBookmark(entry.name));
          noterefs.push({
            source: atom.source,
            imBookmark: im ? normalizeCitationBookmark(im.name) : null,
            targetRef: noterefTargetBookmark(base, atom.source),
          });
        }
        continue;
      }
      if (node.type === FOOTNOTE_NODE && node.attrs?.endnote !== true) {
        const source = typeof node.attrs?.source === "string" ? node.attrs.source : null;
        if (source) {
          const im = open.findLast((entry) => isCitationBookmark(entry.name));
          const refs = open
            .filter((entry) => !isCitationBookmark(entry.name))
            .map((entry) => entry.name);
          const text = importedFootnoteText(node);
          marks.set(source, {
            imBookmark: im ? normalizeCitationBookmark(im.name) : null,
            refBookmarks: refs,
            expectedText: text,
          });
          for (const ref of refs) {
            const lower = ref.toLowerCase();
            refToFootnoteSource.set(lower, source);
            refText.set(lower, text);
          }
        }
        continue;
      }
      if (node.content) visit(node.content);
    }
  };
  visit(base.structure.blocks);

  for (const each of noterefs) {
    const text = each.targetRef ? (refText.get(each.targetRef.toLowerCase()) ?? null) : null;
    marks.set(each.source, {
      imBookmark: each.imBookmark,
      refBookmarks: [],
      expectedText: text,
    });
  }
  return { marks, refToFootnoteSource, refBookmarkAtoms };
}

/**
 * Annotates untouched restored `CITATION_NODE`s in `current` so `AtomPlan`,
 * `notesSplices`, and `DocumentPatch` keep their original XML marks byte for byte.
 * Also returns paragraphs to rewrite: those whose `NOTEREF` Citation lost its target
 * footnote or that footnote's bookmark, so no dangling `NOTEREF` stays in the file, and
 * with Citations `listed` at the end, all that hold one, so none stays a footnote.
 */
export function annotateKeptCitations(
  doc: Y.Doc,
  base: WordDocument,
  current: readonly NodeJSON[],
  yOf: ReadonlyMap<NodeJSON, Y.XmlElement>,
  listed: boolean,
): { kept: KeptCitationMark[]; forceRewrite: Set<NodeJSON> } {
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
  if (candidates.length === 0) return { kept: [], forceRewrite };

  if (listed) {
    for (const { owner } of candidates) if (owner) forceRewrite.add(owner);
    return { kept: [], forceRewrite };
  }

  // A NOTEREF stays kept only while the footnote it refers to and its bookmark are (no dangling NOTEREF).
  const { refToFootnoteSource, refBookmarkAtoms } = indexBaseMarks(base);
  const kept: KeptCitationMark[] = [];
  for (const candidate of candidates) {
    if (candidate.kind === "field") {
      const targetRef = noterefTargetBookmark(base, candidate.source);
      const ref = targetRef?.toLowerCase() ?? "";
      const primary = refToFootnoteSource.get(ref);
      const bookmarked = refBookmarkAtoms.get(ref)?.every((atom) => keptBookmarks.has(atom));
      if (!primary || !keptFootnoteSources.has(primary) || !bookmarked) {
        if (candidate.owner) forceRewrite.add(candidate.owner);
        continue;
      }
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
  return { kept, forceRewrite };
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
  const { marks } = indexBaseMarks(base);
  for (const mark of kept) {
    if (!plan.written(mark.source)) continue;
    const info = marks.get(mark.source);
    if (!info?.imBookmark || info.expectedText === null) continue;
    tracker.keepExisting(info.imBookmark, info.expectedText, mark.nodes.map(citationAttrsOf));
  }
}
