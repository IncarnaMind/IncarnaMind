import type { Citation, CitationLocation } from "../api";

/** A Citation node's Location: stored as an object, or as its JSON. */
function locationOf(value: unknown): CitationLocation | null {
  if (typeof value === "string") {
    try {
      return locationOf(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && "kind" in value
    ? (value as CitationLocation)
    : null;
}

/** A Mind's Citation, from its node's attributes, as minting reads one. */
export function citationOf(attributes: Record<string, unknown>): Citation {
  const string = (value: unknown) => (typeof value === "string" ? value : "");
  const unit = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
  const check = string(attributes.check);
  return {
    passageId: string(attributes.passageId),
    documentId: string(attributes.documentId),
    documentName: string(attributes.documentName),
    contentHash: string(attributes.contentHash),
    pageFrom: unit(attributes.pageFrom),
    pageTo: unit(attributes.pageTo) ?? unit(attributes.pageFrom),
    location: locationOf(attributes.location),
    quote: string(attributes.quote),
    check:
      check === "found" || check === "not-found" || check === "cant-check" ? check : "not-found",
    checkReason: null,
  };
}
