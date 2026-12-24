/**
 * Citations minted for outside agents (#351). Only IncarnaMind mints them:
 * each is a quote the Citation check found at a Location, kept with a short
 * token the agent writes in its text as "[cite:k3x9a2b7]". The token is
 * random, so an agent can't make one up; checking it again later reads what
 * was kept, against the Document as it is then.
 */
import { randomUUID } from "node:crypto";
import { citedTextKept } from "../../shared/citations";
import type { Citation, CitationLocation, KeptCitationText } from "../api";
import type { Database } from "../storage";
import type { AgentCheckedCitation } from "./access";

/** Lower-case letters and digits that can't be misread (no 0, 1, l or o): 5 bits each. */
export const CITE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const TOKEN_LENGTH = 8;

/** Random code over `CITE_ALPHABET`, using Web Crypto so `src/core` stays portable. */
export function randomCiteCode(length: number): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(length));
  let code = "";
  for (const byte of bytes) code += CITE_ALPHABET[byte % CITE_ALPHABET.length];
  return code;
}

/** A Citation token as an agent writes it; the capture is the token itself. */
export const CITATION_TOKEN = /\[cite:([a-z0-9]{1,32})\]/g;

/** How a token is written in text. */
export const citeTag = (token: string) => `[cite:${token}]`;

/**
 * True iff `a` and `b` are at Damerau-Levenshtein distance 1: a single substitution, insertion,
 * deletion, or adjacent transposition. Equal strings return false.
 */
export function isEditDistanceOne(a: string, b: string): boolean {
  if (a === b) return false;
  const diff = a.length - b.length;
  if (diff < -1 || diff > 1) return false;
  if (diff === 0) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (i === a.length) return false;
    let restSame = true;
    for (let j = i + 1; j < a.length; j++) {
      if (a[j] !== b[j]) {
        restSame = false;
        break;
      }
    }
    if (restSame) return true;
    if (i + 1 < a.length && a[i] === b[i + 1] && a[i + 1] === b[i]) {
      for (let j = i + 2; j < a.length; j++) {
        if (a[j] !== b[j]) return false;
      }
      return true;
    }
    return false;
  }
  const shorter = diff < 0 ? a : b;
  const longer = diff < 0 ? b : a;
  let i = 0;
  while (i < shorter.length && shorter[i] === longer[i]) i++;
  for (let j = i; j < shorter.length; j++) {
    if (shorter[j] !== longer[j + 1]) return false;
  }
  return true;
}

/** A Citation minted for an agent. */
export interface AgentCitation {
  token: string;
  pairingId: string;
  passageId: string;
  documentId: string;
  documentName: string;
  contentHash: string;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  quote: string;
}

interface Row {
  token: string;
  pairing_id: string;
  passage_id: string;
  document_id: string;
  document_name: string;
  content_hash: string;
  page_from: number | null;
  page_to: number | null;
  location: string | null;
  quote: string;
}

const COLUMNS =
  "token, pairing_id, passage_id, document_id, document_name, content_hash, page_from, page_to, location, quote";

function parseLocation(json: string | null): CitationLocation | null {
  if (json === null) return null;
  try {
    return JSON.parse(json) as CitationLocation;
  } catch {
    return null;
  }
}

const toCitation = (row: Row): AgentCitation => ({
  token: row.token,
  pairingId: row.pairing_id,
  passageId: row.passage_id,
  documentId: row.document_id,
  documentName: row.document_name,
  contentHash: row.content_hash,
  pageFrom: row.page_from,
  pageTo: row.page_to,
  location: parseLocation(row.location),
  quote: row.quote,
});

const newToken = (): string => randomCiteCode(TOKEN_LENGTH);

export function createAgentCitations(db: Database, now: () => string) {
  const taken = (token: string): boolean =>
    db.get("SELECT 1 FROM agent_citations WHERE token = ? AND deleted_at IS NULL", [token]) !==
    undefined;

  return {
    /** The Documents the pairing was given a token of: a file it cited by its path among them. */
    documentsOf(pairingId: string): Set<string> {
      return new Set(
        db
          .all<{ document_id: string }>(
            "SELECT DISTINCT document_id FROM agent_citations WHERE pairing_id = ? AND deleted_at IS NULL",
            [pairingId],
          )
          .map((row) => row.document_id),
      );
    },

    /**
     * The Citation a token stands for, only for the pairing it was minted for (ADR-0026,
     * decision 3): another agent's token is no token here, so a token seen elsewhere can't be
     * passed off as checked.
     */
    find(pairingId: string, token: string): AgentCitation | null {
      const row = db.get<Row>(
        `SELECT ${COLUMNS} FROM agent_citations
         WHERE token = ? AND pairing_id = ? AND deleted_at IS NULL`,
        [token, pairingId],
      );
      return row ? toCitation(row) : null;
    },

    /**
     * This pairing's own minted Citations whose token is at edit distance 1 from `token`, so a
     * single-character typo can be answered without crossing pairings (#4033).
     */
    near(pairingId: string, token: string): AgentCitation[] {
      const len = token.length;
      if (len < 2) return [];
      const rows = db.all<Row>(
        `SELECT ${COLUMNS} FROM agent_citations
         WHERE pairing_id = ? AND deleted_at IS NULL
           AND length(token) BETWEEN ? AND ?`,
        [pairingId, len - 1, len + 1],
      );
      const found: AgentCitation[] = [];
      for (const row of rows) {
        if (isEditDistanceOne(row.token, token)) found.push(toCitation(row));
      }
      return found;
    },

    /**
     * The token of a Citation the check found, for this pairing: the one it
     * had before for the same quote of the same Passage, or a new one.
     */
    mint(pairingId: string, citation: Citation): AgentCitation {
      if (citation.check !== "found") throw new Error("Only a found quote gets a Citation token.");
      const location = citation.location ? JSON.stringify(citation.location) : null;
      const existing = db.get<Row>(
        `SELECT ${COLUMNS} FROM agent_citations
         WHERE pairing_id = ? AND passage_id = ? AND quote = ? AND content_hash = ?
           AND page_from IS ? AND page_to IS ? AND deleted_at IS NULL`,
        [
          pairingId,
          citation.passageId,
          citation.quote,
          citation.contentHash,
          citation.pageFrom,
          citation.pageTo,
        ],
      );
      if (existing) return toCitation(existing);
      const at = now();
      for (;;) {
        const token = newToken();
        // Rare, but two tokens must never stand for different quotes.
        if (taken(token)) continue;
        db.run(
          `INSERT INTO agent_citations (id, ${COLUMNS}, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            token,
            pairingId,
            citation.passageId,
            citation.documentId,
            citation.documentName,
            citation.contentHash,
            citation.pageFrom,
            citation.pageTo,
            location,
            citation.quote,
            at,
            at,
          ],
        );
        return {
          token,
          pairingId,
          passageId: citation.passageId,
          documentId: citation.documentId,
          documentName: citation.documentName,
          contentHash: citation.contentHash,
          pageFrom: citation.pageFrom,
          pageTo: citation.pageTo,
          location: citation.location,
          quote: citation.quote,
        };
      }
    },
  };
}

export type AgentCitations = ReturnType<typeof createAgentCitations>;

/**
 * When a cited Document is no longer live (unlinked Linked folder vs deleted), keeps its
 * Citation found whenever its quoted text was retained on unlink (#4256).
 */
export function unlinkedReplyCitationState(
  citation: Pick<Citation, "documentId" | "contentHash" | "pageFrom" | "pageTo">,
  keptTexts: readonly KeptCitationText[],
  previouslyFound = true,
): { check: "found" | "cant-check"; checkReason: "document-removed" | null } {
  return previouslyFound && citedTextKept(citation, keptTexts)
    ? { check: "found", checkReason: null }
    : { check: "cant-check", checkReason: "document-removed" };
}

/** The report on a Citation with nothing to show for it, but for what is `given`. */
export const uncheckedCitation = (
  cite: string,
  given: Partial<Omit<AgentCheckedCitation, "cite">> = {},
): AgentCheckedCitation => ({
  cite,
  check: "unknown",
  document: null,
  location: null,
  quote: null,
  changed: false,
  ...given,
});

/** Builds the report and Citation for a reply token whose Document is no longer live (#4256). */
export function unlinkedReplyCitationEntry(
  token: string,
  citation: Omit<Citation, "check" | "checkReason">,
  documentName: string,
  locationText: string | null,
  keptTexts: readonly KeptCitationText[],
  previouslyFound = true,
): { report: AgentCheckedCitation; citation: Citation } {
  const state = unlinkedReplyCitationState(citation, keptTexts, previouslyFound);
  return {
    report: {
      cite: citeTag(token),
      check: state.check,
      document: documentName,
      location: locationText,
      quote: citation.quote,
      changed: false,
    },
    citation: { ...citation, ...state },
  };
}
