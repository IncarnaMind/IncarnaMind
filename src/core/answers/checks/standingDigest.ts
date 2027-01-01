import { createHash } from "node:crypto";

/** The fingerprint of what a result stands on (`standsOn`, `ClaimCheckBasis.judgedWith`). */
export const fingerprintOf = ({ claim, context }: { claim: string; context: string }): string =>
  createHash("sha256").update(`${claim}\n\n${context}`).digest("base64url").slice(0, 22);

/** The digest of what a line's totals add up (`KeptSums.read`), and nothing where it has none (#2994). */
export const sumsDigest = (read: string): string =>
  read && fingerprintOf({ claim: "sums:v1", context: read.normalize("NFC") });

/** Digest of an opening-lines string matching `SentenceFramingParts.opening` (#4873). */
export const openingDigest = (opening: string): string =>
  fingerprintOf({ claim: "opening:v1", context: opening.normalize("NFC") });

/** Digest of own-section unit/scale lines standing above a figure-bearing sentence. */
export const unitsDigest = (lines: readonly string[]): string =>
  fingerprintOf({ claim: "units:v1", context: lines.join("\n").normalize("NFC") });
