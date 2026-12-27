import {
  CALCULATED_FIGURE_NODE,
  type CitationFormatRequest,
  FOOTNOTE_NODE,
  type FormattedCitations,
  type FormattedCluster,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../core/api";
import type { CitationForm } from "./citationStyles";
import { readWordAtom } from "./wordFiles";

export const writesEachCitationInFull = (form: CitationForm, hasOtherNotes: boolean): boolean =>
  form === "note" && hasOtherNotes;

export const isOtherNoteNode = (type: string, attrs?: Record<string, unknown> | null): boolean => {
  if (type === FOOTNOTE_NODE || type === CALCULATED_FIGURE_NODE) return true;
  if (type === WORD_ATOM_NODE || type === WORD_BLOCK_NODE) {
    const kind = readWordAtom(attrs ?? {}).kind;
    return kind === "footnote" || kind === "endnote";
  }
  return false;
};

export function docHasOtherNotes(doc: {
  descendants: (
    f: (node: { type: { name: string }; attrs?: Record<string, unknown> }) => boolean | undefined,
  ) => void;
}): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (isOtherNoteNode(node.type.name, node.attrs)) {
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
