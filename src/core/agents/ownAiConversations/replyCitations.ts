import type { Logger } from "../../adapters";
import {
  addCitedUnit,
  addCitedVersion,
  type CitationFields,
  type CitedUnits,
  type CitedVersions,
} from "../../answers/citedVersions";
import type { NoteCitation } from "../../api";
import { isRecord } from "../../errors";
import type { Database } from "../../storage";
import { extractCitationTokens } from "../inlineCitations";

export function parseReplyCitations(raw: string, log?: Logger): NoteCitation[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (each): each is NoteCitation =>
        isRecord(each) &&
        typeof each.token === "string" &&
        typeof each.documentName === "string" &&
        typeof each.quote === "string" &&
        isRecord(each.citation),
    );
  } catch (error) {
    log?.warn("agents.ownAiConversation.replyCitationsMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return [];
  }
}

export const tokensOfReply = (reply: string): string[] => extractCitationTokens(reply);

/**
 * Calls `visit` with each Citation quoted by a non-deleted Note-conversation reply (#3889):
 * both reply-local `reply_citations` entries and minted `agent_citations` tokens referenced in
 * `reply`. Used at startup to retain quoted Document versions and cited pages, and when unlinking
 * Linked folders or purging deleted Documents.
 */
export function eachOwnAiReplyCitation(
  db: Database,
  visit: (citation: CitationFields) => void,
  log?: Logger,
): void {
  const rows = db.all<{ reply: string; reply_citations: string; pairing_id: string }>(
    `SELECT t.reply, t.reply_citations, c.pairing_id
     FROM own_ai_turns t
     JOIN own_ai_conversations c ON c.id = t.conversation_id AND c.deleted_at IS NULL
     WHERE t.deleted_at IS NULL
       AND (t.reply LIKE '%[cite:%' OR t.reply_citations != '[]')`,
  );
  const tokensByPairing = new Map<string, Set<string>>();
  for (const row of rows) {
    const localTokens = new Set<string>();
    for (const stored of parseReplyCitations(row.reply_citations, log)) {
      localTokens.add(stored.token);
      if (stored.citation.documentId) {
        visit({
          documentId: stored.citation.documentId,
          contentHash: stored.citation.contentHash,
          pageFrom: stored.citation.pageFrom,
          pageTo: stored.citation.pageTo,
          location: stored.citation.location,
        });
      }
    }
    for (const token of tokensOfReply(row.reply)) {
      if (localTokens.has(token)) continue;
      let set = tokensByPairing.get(row.pairing_id);
      if (!set) {
        set = new Set();
        tokensByPairing.set(row.pairing_id, set);
      }
      set.add(token);
    }
  }
  for (const [pairingId, tokenSet] of tokensByPairing) {
    const tokens = [...tokenSet];
    for (let at = 0; at < tokens.length; at += 500) {
      const batch = tokens.slice(at, at + 500);
      const cited = db.all<{
        document_id: string;
        content_hash: string;
        page_from: number | null;
        page_to: number | null;
        location: string | null;
      }>(
        `SELECT document_id, content_hash, page_from, page_to, location
         FROM agent_citations
         WHERE pairing_id = ? AND deleted_at IS NULL
           AND token IN (SELECT value FROM json_each(?))`,
        [pairingId, JSON.stringify(batch)],
      );
      for (const row of cited) {
        let location: unknown = null;
        if (row.location !== null) {
          try {
            location = JSON.parse(row.location);
          } catch {
            location = null;
          }
        }
        visit({
          documentId: row.document_id,
          contentHash: row.content_hash,
          pageFrom: row.page_from,
          pageTo: row.page_to,
          location,
        });
      }
    }
  }
}

/** Adds the versions quoted by Note-conversation replies to `cited` (#3889). */
export function addOwnAiReplyCitedVersions(db: Database, cited: CitedVersions, log?: Logger): void {
  eachOwnAiReplyCitation(db, (citation) => addCitedVersion(citation, cited), log);
}

/** Adds the Units quoted by Note-conversation replies in `documentIds` to `cited` (#3889). */
export function addOwnAiReplyCitedUnits(
  db: Database,
  documentIds: ReadonlySet<string>,
  cited: CitedUnits[],
  log?: Logger,
): void {
  eachOwnAiReplyCitation(db, (citation) => addCitedUnit(citation, documentIds, cited), log);
}
