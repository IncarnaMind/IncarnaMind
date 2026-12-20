import { isRecord } from "../../errors";
import { AgentRefusedError } from "../refusals";

/** The Unit span a Citation or Passage covers, as `src/shared/units.ts` counts Units (#406). */
export interface AgentCitationUnits {
  from: number;
  to: number;
}

/** Optional soft-deleted Document lookups for `check_citations` (#406). */
export interface RemovedDocumentDeps {
  removedDocument(
    documentId: string,
    reached: ReadonlySet<string>,
    allowCitedOutside: boolean,
  ): { id: string; name: string; contentHash: string } | null;
  removedByFingerprint(
    prefix: string,
    reached: ReadonlySet<string>,
  ): { id: string; name: string; contentHash: string }[];
}

/** First 16 lowercase hex digits of a Document version's SHA-256 (`content_hash`). */
export const CITATION_FINGERPRINT_LENGTH = 16;

const MIN_FINGERPRINT_PREFIX = 8;
const HEX_PREFIX = /^[0-9a-f]{8,64}$/;

export function citationFingerprint(contentHash: string | null | undefined): string | null {
  if (!contentHash) return null;
  return contentHash.slice(0, CITATION_FINGERPRINT_LENGTH).toLowerCase();
}

export function citationUnits(
  pageFrom: number | null | undefined,
  pageTo: number | null | undefined,
): AgentCitationUnits | null {
  if (typeof pageFrom !== "number" || typeof pageTo !== "number") return null;
  return { from: pageFrom, to: pageTo };
}

/** Normalises a hex fingerprint prefix for matching; null when absent or not a valid hex prefix. */
export function parseFingerprintPrefix(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new AgentRefusedError("invalid", "fingerprint must be text.");
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length < MIN_FINGERPRINT_PREFIX || !HEX_PREFIX.test(trimmed)) return null;
  return trimmed;
}

/** Validates an optional `{ from, to } | null` Units span in `check_citations` input. */
export function parseCitationUnitsInput(value: unknown): AgentCitationUnits | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (
    !isRecord(value) ||
    typeof value.from !== "number" ||
    typeof value.to !== "number" ||
    !Number.isInteger(value.from) ||
    !Number.isInteger(value.to) ||
    value.from < 1 ||
    value.to < value.from
  ) {
    throw new AgentRefusedError(
      "invalid",
      "units must be { from, to } with whole numbers from 1, or null.",
    );
  }
  return { from: value.from, to: value.to };
}
