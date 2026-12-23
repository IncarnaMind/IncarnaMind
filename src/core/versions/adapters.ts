import { readFile, rm, rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import * as Y from "yjs";
import { readClaimCheck } from "../../shared/claimChecks";
import { madeForFootnote } from "../../shared/footnoteChecks";
import { markValueOf } from "../../shared/markKeys";
import { eachCitation } from "../answers/citedVersions";
import { CLAIM_CHECK_MARK, type DocumentVersionText, FOOTNOTE_NODE } from "../api";
import { extractDocx } from "../documents/formats/docx";
import { writeWholeFile } from "../documents/writeWhole";
import type { MindContent } from "../mindContent";
import type { Database } from "../storage";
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

/** Removes a rolled-back version file and its parent version folder if now empty. */
export async function removeVersionFile(path: string): Promise<void> {
  await rm(path, { force: true });
  await rmdir(dirname(path)).catch(() => undefined);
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
        const inFootnote = node instanceof Y.XmlElement && node.nodeName === FOOTNOTE_NODE;
        for (const child of node.toArray()) {
          if (child instanceof Y.XmlText) {
            for (const delta of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
              const raw = markValueOf(CLAIM_CHECK_MARK, delta.attributes);
              const parsed = raw ? readClaimCheck(raw) : null;
              if (parsed && (!inFootnote || madeForFootnote(parsed)))
                seen.set(parsed.id, parsed.state);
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
