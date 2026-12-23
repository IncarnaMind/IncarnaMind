/**
 * Verbatim-repeat deduplication for note citation styles (#1381): a style's own form for a
 * repeat ("Id.", Chicago's short note) differs from the first note's text and keeps its own
 * footnote, while a verbatim repeat reuses the first note's number.
 */
import type { FootnoteNumbering } from "../../shared/footnoteNumbers";
import type { Inline } from "../mindText";

export function citationSubjectOf(item: Extract<Inline, { kind: "citation" }>) {
  return {
    documentId: item.work.documentId,
    documentName: item.work.documentName ?? null,
    contentHash: item.work.contentHash ?? null,
    location: item.work.location,
    unverified: item.footnote.unverified,
    link: item.footnote.link ?? null,
  };
}

export class StyledNoteNumbers {
  private readonly seen = new Map<string, { number: number; text: string }>();

  /**
   * Returns `{ number, first }` for a formatted note `text` citing `of`. When `shared` is false
   * (e.g. a pending change), always allocates a fresh footnote number.
   */
  note(
    numbering: FootnoteNumbering,
    of: string | undefined,
    text: string,
    shared: boolean,
  ): { number: number; first: boolean } {
    const key = shared && of !== undefined ? `style\n${of}` : null;
    const first = key === null ? undefined : this.seen.get(key);
    if (first?.text === text) return { number: first.number, first: false };
    const number = numbering.footnote();
    if (key !== null && !first) this.seen.set(key, { number, text });
    return { number, first: true };
  }

  /** Allocates or reuses a footnote number for a styled note and appends `note` to `notes` on first use. */
  append(
    numbering: FootnoteNumbering,
    notes: string[],
    item: { of?: string; inserted?: unknown; deleted?: unknown },
    note: string,
  ): number {
    const res = this.note(numbering, item.of, note, !item.inserted && !item.deleted);
    if (res.first) notes.push(note);
    return res.number;
  }
}
