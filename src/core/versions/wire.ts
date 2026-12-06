import { readFile } from "node:fs/promises";
import * as Y from "yjs";
import { readClaimCheck } from "../../shared/claimChecks";
import { eachCitation } from "../answers/citedVersions";
import { CLAIM_CHECK_MARK, type DocumentVersionText } from "../api";
import { extractDocx } from "../documents/formats/docx";
import { writeWholeFile } from "../documents/writeWhole";
import type { MindContent } from "../mindContent";
import type { Database } from "../storage";
import { createVersions, type VersionsDeps } from "./index";
import type { VersionCheckState } from "./types";

/** Reads a file from disk as bytes (host adapter wrapper for `src/core/versions`). */
export async function readVersionFile(path: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(path));
}

/** Atomically writes bytes to a file (host adapter wrapper for `src/core/versions`). */
export async function writeVersionFile(
  path: string,
  bytes: Uint8Array,
  now: () => string,
): Promise<void> {
  await writeWholeFile(path, bytes, now());
}

/** Extracts plain text pages from `.docx` bytes when `document_pages` has no stored copy for an old version. */
export async function extractDocxPages(bytes: Uint8Array): Promise<DocumentVersionText["pages"]> {
  const { units } = await extractDocx(bytes);
  return units.map((unit) => ({
    page: unit.page ?? 1,
    text: unit.text,
    kind: unit.kind ?? "section",
    label: null,
  }));
}

/** Counts live citations / retained references pointing at each `contentHash` of `documentId`. */
export function citedCountsForDocument(
  db: Database,
  content: Pick<MindContent, "peek">,
  documentId: string,
): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (hash: string | null | undefined) => {
    if (!hash) return;
    counts.set(hash, (counts.get(hash) ?? 0) + 1);
  };
  const liveMinds = db.all<{ id: string }>("SELECT id FROM minds WHERE deleted_at IS NULL");
  for (const { id } of liveMinds) {
    try {
      content.peek(id, (blocks) => {
        eachCitation(
          blocks,
          (citation) => {
            if (citation.documentId === documentId && typeof citation.contentHash === "string") {
              bump(citation.contentHash);
            }
          },
          { charts: true },
        );
      });
    } catch {
      // Unreadable or newer-version Mind: skip silently.
    }
  }
  const retained = db.all<{ content_hash: string; total: number }>(
    `SELECT content_hash, COUNT(*) AS total FROM retained_versions
     WHERE document_id = ? AND deleted_at IS NULL
     GROUP BY content_hash`,
    [documentId],
  );
  for (const row of retained) {
    if (!counts.has(row.content_hash)) {
      counts.set(row.content_hash, Number(row.total));
    }
  }
  return counts;
}

/** Summarizes claim check marks recorded inside a live Mind's blocks. */
export function mindCheckState(
  content: Pick<MindContent, "peek">,
  mindId: string,
): VersionCheckState | null {
  try {
    return content.peek(mindId, (blocks) => {
      const seen = new Map<string, string>();
      const walk = (node: Y.XmlElement | Y.XmlFragment) => {
        for (const child of node.toArray()) {
          if (child instanceof Y.XmlText) {
            for (const delta of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
              const raw = delta.attributes?.[CLAIM_CHECK_MARK];
              const parsed = raw ? readClaimCheck(raw) : null;
              if (parsed) seen.set(parsed.id, parsed.state);
            }
          } else if (child instanceof Y.XmlElement) {
            walk(child);
          }
        }
      };
      walk(blocks);
      if (seen.size === 0) return { status: "unchecked" };
      let issues = 0;
      let judged = 0;
      for (const state of seen.values()) {
        if (state === "unsupported" || state === "contradicted") {
          issues++;
          judged++;
        } else if (state === "supported" || state === "opinion") {
          judged++;
        }
      }
      if (issues > 0) return { status: "issues", count: issues };
      if (judged > 0) return { status: "checked" };
      return { status: "unchecked" };
    });
  } catch {
    return null;
  }
}

/** Wraps `aiOutputs` so Note turns also record an attributed checkpoint for the version list. */
export function withNoteCheckpoints<
  T extends {
    recordNoteOutput(input: {
      mindId: string;
      agent: string;
      pairingId: string;
      conversationId: string;
      turnId: string;
    }): void;
  },
>(
  outputs: T,
  saveAiCheckpoint: (
    mindId: string,
    provenance: {
      actorKind: "ai";
      agent: string;
      pairingId: string;
      conversationId: string;
      turnId: string;
    },
  ) => void,
): T {
  return {
    ...outputs,
    recordNoteOutput(input) {
      outputs.recordNoteOutput(input);
      saveAiCheckpoint(input.mindId, {
        actorKind: "ai",
        agent: input.agent,
        pairingId: input.pairingId,
        conversationId: input.conversationId,
        turnId: input.turnId,
      });
    },
  };
}

/** Wraps deck hand-edit and proposal-accept calls so User-owned deck edits record provenance. */
export function trackDeckEdit<
  T extends { kind: string; documentId?: string; contentHash?: string; saved?: { kind: string } },
>(
  promise: Promise<T>,
  record: (input: { documentId: string; contentHash: string; actorKind: "user" }) => void,
): Promise<T> {
  return promise.then((result) => {
    if (
      result.kind === "saved" &&
      result.saved?.kind === "file" &&
      result.documentId &&
      result.contentHash
    ) {
      record({ documentId: result.documentId, contentHash: result.contentHash, actorKind: "user" });
    }
    return result;
  });
}

/** Wraps deck proposal acceptance so confirmed AI deck edits record provenance. */
export function trackDeckProposalAccept<
  T extends { documentId: string; contentHash: string; saved: { kind: string } },
>(
  proposal: { agentName: string; pairingId: string; summary: string } | null | undefined,
  promise: Promise<T>,
  record: (input: {
    documentId: string;
    contentHash: string;
    actorKind: "ai";
    agent: string;
    pairingId: string;
    request: string;
  }) => void,
): Promise<T> {
  return promise.then((result) => {
    if (proposal && result.saved.kind === "file") {
      record({
        documentId: result.documentId,
        contentHash: result.contentHash,
        actorKind: "ai",
        agent: proposal.agentName,
        pairingId: proposal.pairingId,
        request: proposal.summary,
      });
    }
    return result;
  });
}

/** Builds the unified versions service from core's stores with host file adapters already wired. */
export function wireCoreVersions(
  base: Omit<
    VersionsDeps,
    "readFile" | "writeFile" | "extractDocxText" | "citedCounts" | "checkStateForMind"
  >,
) {
  return createVersions({
    ...base,
    readFile: readVersionFile,
    writeFile: (path, bytes) => writeVersionFile(path, bytes, base.now),
    extractDocxText: extractDocxPages,
    citedCounts: (documentId) => citedCountsForDocument(base.db, base.content, documentId),
    checkStateForMind: (mindId) => mindCheckState(base.content, mindId),
  });
}
