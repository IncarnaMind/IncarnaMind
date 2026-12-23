/**
 * Footnote numbering for Markdown exports (#1381): uses `FootnoteNumbering` so repeated
 * Citations and verbatim citation-style notes share one footnote number, matching Word and PDF.
 */
import { citedSpeakers, footnoteSubjectKey, type LiveDocument } from "../../shared/citations";
import { FootnoteNumbering } from "../../shared/footnoteNumbers";
import { resolveTimeLocation } from "../../shared/sectionLabels";
import type { CitationAttributes, CitedWork } from "../api";
import { type Block, citedWork as defaultCitedWork, type Footnote, type Inline } from "../mindText";
import type { ExportLabels } from "./labels";
import { renderMarkdown } from "./markdown";
import { citationSource } from "./markdownSources";
import { noteChecks } from "./noteChecks";
import { citationSubjectOf, StyledNoteNumbers } from "./styledNoteNumbers";

/** Resolves a Citation's `CitedWork` with split-Transcript speaker/time placement (#138, #1381). */
export function resolvedCitedWork(
  attributes: Record<string, unknown>,
  documents: readonly LiveDocument[],
): CitedWork {
  const cited = attributes as Partial<CitationAttributes>;
  const work = defaultCitedWork(attributes);
  return {
    ...work,
    location: resolveTimeLocation(
      work.location,
      citedSpeakers(cited, documents),
      typeof cited.quote === "string" ? cited.quote : null,
    ),
  };
}

/** Encodes a Mind's Markdown export into its file bytes, sidecar pictures, and footnote count. */
export function encodeMarkdownExport(blocks: readonly Block[], labels: ExportLabels) {
  const written = renderMarkdown("", blocks, labels);
  return {
    data: new TextEncoder().encode(written.text),
    files: written.pictures.map(({ name, data }) => ({ name, data })),
    footnotes: written.footnotes,
  };
}

export type WrittenFootnote =
  | { kind: "citation"; footnote: Footnote }
  | { kind: "note"; text: string };

export interface MarkdownFootnotes {
  note(entry: WrittenFootnote): number;
  citation(item: Extract<Inline, { kind: "citation" }>, pending: boolean): number;
  styledCite(item: Extract<Inline, { kind: "cite" }>, text: string, pending: boolean): number;
  render(): string;
  count(): number;
}

export function createMarkdownFootnotes(
  blocks: readonly Block[],
  labels: ExportLabels,
  agent: boolean,
): MarkdownFootnotes {
  const footnotes: WrittenFootnote[] = [];
  const sourceNumbers = agent ? new Map<string, number>() : null;
  const numbering = new FootnoteNumbering();
  const checks = noteChecks(blocks);
  const styled = new StyledNoteNumbers();

  const push = (entry: WrittenFootnote): number => {
    const n = numbering.footnote();
    footnotes[n - 1] = entry;
    return n;
  };

  const sourceNote = (numbers: Map<string, number>, footnote: Footnote): number => {
    const source = citationSource(footnote, labels, false);
    const n = numbers.get(source) ?? push({ kind: "note", text: source });
    numbers.set(source, n);
    return n;
  };

  return {
    note(entry) {
      if (sourceNumbers && entry.kind === "citation")
        return sourceNote(sourceNumbers, entry.footnote);
      return push(entry);
    },
    citation(item, pending) {
      if (sourceNumbers) return sourceNote(sourceNumbers, item.footnote);
      const subject = citationSubjectOf(item);
      const shared = !pending && item.inserted === undefined && item.deleted === undefined;
      const key = shared ? footnoteSubjectKey(subject) : null;
      const numbered =
        key === null ? { number: numbering.footnote(), first: true } : numbering.citation(subject);
      if (numbered.first) {
        const lines = key === null ? (item.footnote.checked ?? []) : (checks.get(key) ?? []);
        footnotes[numbered.number - 1] = {
          kind: "citation",
          footnote:
            lines.length > 0
              ? { ...item.footnote, checked: lines }
              : { ...item.footnote, checked: undefined },
        };
      }
      return numbered.number;
    },
    styledCite(item, text, pending) {
      const shared = !pending && !item.inserted && !item.deleted;
      const { number, first } = styled.note(numbering, item.of, text, shared);
      if (first) footnotes[number - 1] = { kind: "note", text };
      return number;
    },
    render() {
      return footnotes
        .map((footnote, index) => {
          const text =
            footnote.kind === "note"
              ? footnote.text.replace(/\n/g, "\n    ")
              : citationSource(footnote.footnote, labels);
          return `[^${index + 1}]: ${text}`;
        })
        .join("\n");
    },
    count() {
      return footnotes.length;
    },
  };
}
