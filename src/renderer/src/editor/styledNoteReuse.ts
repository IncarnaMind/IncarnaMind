/**
 * Verbatim-repeat footnote reuse for note citation styles in the Note editor (#1381): matches
 * Word, PDF and Markdown so a style that repeats a note word-for-word reuses its number, while
 * Bluebook's "Id." and Chicago's shortened note keep their own footnotes.
 */
import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import type {
  CitationAttributes,
  CitationLocation,
  FormattedCitations,
  StyledRun,
} from "../../../core/api";
import {
  type CitationLive,
  citationSubject,
  footnoteSubjectKey,
  type LiveDocument,
  shownDocumentName,
} from "../../../shared/citations";
import type { FootnoteNumbering } from "../../../shared/footnoteNumbers";
import { citationLocation } from "../../../shared/locations";
import { locationForDocument } from "../../../shared/sectionLabels";
import { type CitationCluster, citationClusters } from "./citationClusters";
import { citationLiveOf, setStyledNoteTexts } from "./citationNumbers";

/** Formatted note text keyed by the cluster's lead Citation key, plus its source key. */
export interface StyledNoteInfo {
  of: string;
  text: string;
}

export function styledNotesMap(
  clusters: readonly CitationCluster[],
  formatted: FormattedCitations | null,
  signatures: readonly string[],
  live: CitationLive,
): ReadonlyMap<string, StyledNoteInfo> {
  if (formatted?.form !== "note") return new Map();
  const map = new Map<string, StyledNoteInfo>();
  for (let i = 0; i < clusters.length; i++) {
    const cluster = clusters[i];
    const lead = cluster?.members[0];
    if (!cluster || !lead || signatures[i] !== cluster.signature) continue;
    const text = (formatted.clusters[i]?.runs ?? []).map((r) => r.text).join("");
    if (!text) continue;
    const of = cluster.members
      .map((member) => footnoteSubjectKey(citationSubject(member.attributes, live)))
      .join("\n");
    map.set(lead.key, { of, text });
  }
  return map;
}

export function sameStyledNotes(
  a: ReadonlyMap<string, StyledNoteInfo>,
  b: ReadonlyMap<string, StyledNoteInfo>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const other = b.get(k);
    if (!other || other.of !== v.of || other.text !== v.text) return false;
  }
  return true;
}

/**
 * In a note style, the note a Citation's cluster is written as, by the key of the cluster's
 * first Citation (`NumberedCitation.key`), once it is formatted as it is now; null otherwise.
 */
export function noteOfCitation(
  state: EditorState,
  formatting: { formatted: FormattedCitations | null; signatures: readonly string[] } | undefined,
  key: string,
): StyledRun[] | null {
  if (formatting?.formatted?.form !== "note") return null;
  const clusters = citationClusters(state);
  const index = clusters.findIndex((cluster) => cluster.members[0]?.key === key);
  const cluster = clusters[index];
  if (!cluster || formatting.signatures[index] !== cluster.signature) return null;
  return (formatting.formatted.clusters[index]?.runs ?? []).map(({ work: _, ...run }) => run);
}

/** Pushes formatted note-style texts into the editor's CitationNumbers plugin. */
export function syncStyledNoteTexts(
  editor: Editor,
  formatted: FormattedCitations | null,
  signatures: readonly string[],
): void {
  if (editor.isDestroyed) return;
  const notes = formatted
    ? styledNotesMap(
        citationClusters(editor.state),
        formatted,
        signatures,
        citationLiveOf(editor.state),
      )
    : new Map<string, StyledNoteInfo>();
  setStyledNoteTexts(editor.view, notes);
}

/** Location shown on a Citation card, stripping a section or sheet duplicating the Document name. */
export const cardLocation = (
  attributes: Partial<CitationAttributes>,
  documents: readonly LiveDocument[] | null = null,
): CitationLocation | null =>
  locationForDocument(citationLocation(attributes), shownDocumentName(attributes, documents));

export interface FormatSyncProgress {
  asked: string;
  latest: number;
  formatted: FormattedCitations | null;
  signatures: string;
}

export const initialFormatProgress = (): FormatSyncProgress => ({
  asked: "",
  latest: 0,
  formatted: null,
  signatures: "",
});

export function recordFormattedSync(
  progress: FormatSyncProgress,
  editor: Editor,
  formatted: FormattedCitations | null,
  signatures: readonly string[],
): void {
  progress.formatted = formatted;
  progress.signatures = signatures.join("\u0000");
  syncStyledNoteTexts(editor, formatted, signatures);
}

export function resyncMovedClusters(
  progress: FormatSyncProgress,
  editor: Editor,
  signatures: readonly string[],
  onUpdate: () => void,
): void {
  const signatureKey = signatures.join("\u0000");
  if (!progress.formatted || signatureKey === progress.signatures) return;
  progress.signatures = signatureKey;
  onUpdate();
  syncStyledNoteTexts(editor, progress.formatted, signatures);
}

export class NoteStyleNumbers {
  private readonly seen = new Map<string, { number: number; text: string }>();

  numberFor(
    numbering: FootnoteNumbering,
    key: string,
    attributes: CitationAttributes,
    pending: boolean,
    styledNotes: ReadonlyMap<string, StyledNoteInfo>,
  ): { number: number; footnote: boolean } {
    if (pending) return { number: numbering.footnote(), footnote: true };
    const info = styledNotes.get(key);
    if (!info) return { number: numbering.footnote(), footnote: true };
    const first = this.seen.get(info.of);
    if (first?.text === info.text) return { number: first.number, footnote: false };
    const number = numbering.footnote();
    if (!first && attributes.documentId !== undefined) {
      this.seen.set(info.of, { number, text: info.text });
    }
    return { number, footnote: true };
  }
}
