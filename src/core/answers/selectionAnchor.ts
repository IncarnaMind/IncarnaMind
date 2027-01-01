import { joinUnits, quoteInUnits } from "../../shared/locations";
import { cleanQuote } from "../../shared/quotedSpans";
import type { AnnotationAnchor, CitedSelection, SelectedPart } from "../api";
import { matchingOf } from "./citations";
import type { RecheckDocuments } from "./recheckDocuments";

const AROUND = 80;

/** Shifts a moved highlight's stored anchor onto its new unit(s), leaving unfound anchors untouched. */
export function movedAnchor(
  anchor: AnnotationAnchor,
  pageFrom: number | null,
  pageTo: number | null,
): AnnotationAnchor {
  if (pageFrom === null) return anchor;
  const to = pageTo ?? pageFrom;
  const known = anchor.parts.flatMap((part) => (part.unit === null ? [] : [part.unit]));
  const minUnit = known.length > 0 ? Math.min(...known) : null;
  let changed = false;
  const parts = anchor.parts.map((part) => {
    if (part.unit === null || minUnit === null) return part;
    const shifted = Math.min(to, Math.max(pageFrom, part.unit + (pageFrom - minUnit)));
    if (shifted === part.unit) return part;
    changed = true;
    return { ...part, unit: shifted };
  });
  const unitChanged = anchor.unit !== undefined && anchor.unit !== pageFrom;
  if (!changed && !unitChanged) return anchor;
  return {
    ...anchor,
    parts,
    ...(anchor.unit !== undefined && { unit: pageFrom }),
  };
}

/** Captures surrounding words from the matched unit(s) when a newly created highlight lacks them. */
export function captureSelectionAround(
  documents: RecheckDocuments,
  documentId: string,
  cited: CitedSelection,
  parts: readonly SelectedPart[],
  around: { before?: string; after?: string } | undefined,
): { before?: string; after?: string } | undefined {
  if (parts.length === 0 || cited.contentHash === null || cited.quote.trim() === "") return around;
  const hasBefore = (parts[0]?.before ?? around?.before ?? "") !== "";
  const hasAfter = (parts.at(-1)?.after ?? around?.after ?? "") !== "";
  if (hasBefore && hasAfter) return around;
  const covered = documents.pageTexts(documentId, cited.contentHash, cited.pageFrom, cited.pageTo);
  if (covered.length === 0) return around;
  const matching = matchingOf(covered);
  const found = quoteInUnits(covered, cleanQuote(cited.quote), { ...matching, unique: true });
  if (!found || found.length === 0) return around;
  const joined = joinUnits(covered).text;
  const start = found[0]?.start ?? 0;
  const end = found.at(-1)?.end ?? 0;
  const before = hasBefore ? around?.before : joined.slice(Math.max(0, start - AROUND), start);
  const after = hasAfter ? around?.after : joined.slice(end, end + AROUND);
  if (!before && !after) return around;
  return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}
