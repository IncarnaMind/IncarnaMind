/**
 * Incremental index of which `(documentId, contentHash)` versions are currently quoted by any
 * Note, conversation, Own AI reply or retained version (#576). Built lazily on first lookup so
 * startup stays untouched; Note edits mark only that Note dirty, avoiding an O(notes * minds)
 * walk when a vault transitions.
 */
import type * as Y from "yjs";
import type { Logger } from "../adapters";
import { addOwnAiReplyCitedVersions } from "../agents/ownAiConversations";
import type { Conversations } from "../conversations";
import type { MindContent } from "../mindContent";
import type { Database } from "../storage";
import { addCitedVersions, type CitedVersions, isCited as isVersionInMap } from "./citedVersions";

export interface CitedVersionsIndexDeps {
  db: Database;
  content: Pick<MindContent, "peek" | "peekDeleted">;
  eachCitingMind: (visit: (blocks: Y.XmlFragment, mindId: string) => void) => void;
  conversations: Pick<Conversations, "addCitedVersions">;
  log?: Logger;
}

function mergeVersions(target: CitedVersions, source: CitedVersions): void {
  for (const [docId, hashes] of source) {
    if (hashes === "any") {
      target.set(docId, "any");
      continue;
    }
    const existing = target.get(docId);
    if (existing === "any") continue;
    if (!existing) {
      target.set(docId, new Set(hashes));
    } else {
      for (const hash of hashes) existing.add(hash);
    }
  }
}

export function createCitedVersionsIndex(deps: CitedVersionsIndexDeps) {
  const { db, content, eachCitingMind, conversations, log } = deps;
  let mindVersions: Map<string, CitedVersions> | null = null;
  let mergedMinds: CitedVersions = new Map();
  let unknownFigureMinds = new Set<string>();
  const dirtyMinds = new Set<string>();

  let convStamp = "";
  let convVersions: CitedVersions = new Map();
  let replyStamp = "";
  let replyVersions: CitedVersions = new Map();

  const readMindInto = (
    mindId: string,
    blocks: Y.XmlFragment,
    target: Map<string, CitedVersions>,
    unknown: Set<string>,
  ): void => {
    const versions: CitedVersions = new Map();
    let complete = true;
    try {
      complete = addCitedVersions(blocks, versions);
    } catch (error) {
      complete = false;
      log?.warn("citedVersionsIndex.mindReadFailed", {
        mindId,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    target.set(mindId, versions);
    if (complete) unknown.delete(mindId);
    else unknown.add(mindId);
  };

  const rebuildMergedMinds = (): void => {
    const merged: CitedVersions = new Map();
    if (mindVersions) {
      for (const versions of mindVersions.values()) mergeVersions(merged, versions);
    }
    mergedMinds = merged;
  };

  const ensureMinds = (): void => {
    if (mindVersions === null) {
      const built = new Map<string, CitedVersions>();
      const unknown = new Set<string>();
      eachCitingMind((blocks, mindId) => readMindInto(mindId, blocks, built, unknown));
      mindVersions = built;
      unknownFigureMinds = unknown;
      dirtyMinds.clear();
      rebuildMergedMinds();
      return;
    }
    if (dirtyMinds.size === 0) return;
    const ids = [...dirtyMinds];
    dirtyMinds.clear();
    const target = mindVersions;
    for (const mindId of ids) {
      const row = db.get<{ deleted: number }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM minds WHERE id = ? AND purged_at IS NULL",
        [mindId],
      );
      if (!row) {
        target.delete(mindId);
        unknownFigureMinds.delete(mindId);
        continue;
      }
      const visit = (blocks: Y.XmlFragment) =>
        readMindInto(mindId, blocks, target, unknownFigureMinds);
      if (row.deleted === 0) content.peek(mindId, visit);
      else content.peekDeleted(mindId, visit);
    }
    rebuildMergedMinds();
  };

  const ensureConversations = (): void => {
    const msg = db.get<{ n: number; u: string }>(
      "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM conversation_messages",
    );
    const conv = db.get<{ n: number; u: string }>(
      "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM conversations",
    );
    const stamp = `${msg?.n ?? 0}:${msg?.u ?? ""}|${conv?.n ?? 0}:${conv?.u ?? ""}`;
    if (stamp === convStamp) return;
    convStamp = stamp;
    const next: CitedVersions = new Map();
    conversations.addCitedVersions(next);
    convVersions = next;
  };

  const ensureReplies = (): void => {
    const turn = db.get<{ n: number; u: string }>(
      "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM own_ai_turns",
    );
    const conv = db.get<{ n: number; u: string }>(
      "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM own_ai_conversations",
    );
    const stamp = `${turn?.n ?? 0}:${turn?.u ?? ""}|${conv?.n ?? 0}:${conv?.u ?? ""}`;
    if (stamp === replyStamp) return;
    replyStamp = stamp;
    const next: CitedVersions = new Map();
    addOwnAiReplyCitedVersions(db, next, log);
    replyVersions = next;
  };

  const isRetained = (documentId: string, contentHash: string): boolean =>
    db.get(
      `SELECT 1 FROM retained_versions
       WHERE deleted_at IS NULL AND document_id = ? AND content_hash = ? LIMIT 1`,
      [documentId, contentHash],
    ) !== undefined;

  return {
    /** Marks a Mind dirty after its Yjs content changed or it was purged/restored. */
    mindChanged(mindId: string): void {
      if (mindVersions !== null) dirtyMinds.add(mindId);
    },

    /** Whether any Note, conversation, Own AI reply or retained version cites `(documentId, contentHash)`. */
    isCited(documentId: string, contentHash: string): boolean {
      ensureMinds();
      if (unknownFigureMinds.size > 0 || isVersionInMap(mergedMinds, documentId, contentHash)) {
        return true;
      }
      if (isRetained(documentId, contentHash)) return true;
      ensureConversations();
      if (isVersionInMap(convVersions, documentId, contentHash)) return true;
      ensureReplies();
      return isVersionInMap(replyVersions, documentId, contentHash);
    },
  };
}
