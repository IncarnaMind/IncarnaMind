import type * as Y from "yjs";
import {
  CALCULATED_FIGURE_NODE,
  type CitationFormatRequest,
  FOOTNOTE_NODE,
  type FormattedCitations,
  type FormattedCluster,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../core/api";
import { readCalculatedFigureAttributes } from "./calculatedFigures";
import type { CitationForm } from "./citationStyles";
import { calculatedSources } from "./figureRuns";
import { readWordAtom } from "./wordFiles";

export const writesEachCitationInFull = (form: CitationForm, hasOtherNotes: boolean): boolean =>
  form === "note" && hasOtherNotes;

export const isOtherNoteNode = (
  type: string,
  attrs?: Record<string, unknown> | null,
  yDoc?: Y.Doc | null,
): boolean => {
  if (type === FOOTNOTE_NODE) return true;
  if (type === CALCULATED_FIGURE_NODE) {
    const parsed = readCalculatedFigureAttributes(attrs ?? {});
    return Boolean(parsed?.figure.analysis && !calculatedSources(parsed, yDoc ?? null).analysis);
  }
  if (type === WORD_ATOM_NODE || type === WORD_BLOCK_NODE) {
    const kind = readWordAtom(attrs ?? {}).kind;
    return kind === "footnote" || kind === "endnote";
  }
  return false;
};

export function docHasOtherNotes(
  doc: {
    descendants: (
      f: (node: { type: { name: string }; attrs?: Record<string, unknown> }) => boolean | undefined,
    ) => void;
  },
  yDoc?: Y.Doc | null,
): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (isOtherNoteNode(node.type.name, node.attrs, yDoc)) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

export async function formatNoteCitations(
  format: (request: CitationFormatRequest) => Promise<FormattedCitations>,
  request: CitationFormatRequest,
  hasOtherNotes: boolean,
): Promise<FormattedCitations> {
  const all = await format(request);
  if (!writesEachCitationInFull(all.form, hasOtherNotes) || request.clusters.length <= 1) {
    return all;
  }
  const clusters: FormattedCluster[] = [];
  for (const cluster of request.clusters) {
    const alone = await format({ ...request, clusters: [cluster] });
    clusters.push(alone.clusters[0] ?? { runs: [] });
  }
  return { ...all, clusters };
}
