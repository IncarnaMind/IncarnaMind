/**
 * A checked file's results, kept when a new version of it is read (#4972), as a Note keeps the ones
 * an edit doesn't touch: the check of the new version is made from its text, and each line that
 * reads as it did, with what it was checked with, takes its result over (`carryChecks`). Nothing is
 * asked of an AI; the next check asks about the rest.
 *
 * One such check is stored per file beside those the User ran, the newest version's: a large
 * sheet's takes tens of MB, and all it holds is copied from a check that stays.
 */
import type { Document } from "../../api";
import { NotFoundError } from "../../errors";
import type { Logger } from "../../logger";
import { LANDED } from "./carryChecks";
import { carryRun } from "./carryRun";
import type { FileCheck, FileChecks } from "./fileChecks";
import { newestCheckedAt } from "./newestCheck";
import type { MakeFileCheckInput, MakeFileCheckResult } from "./verify";

export interface KeptResultsOptions {
  fileChecks: Pick<
    FileChecks,
    "find" | "ofDocuments" | "content" | "hold" | "isUntouched" | "setUntouched" | "removeUntouched"
  >;
  document(documentId: string): Pick<Document, "contentHash" | "kind">;
  checks: {
    makeCheck(input: MakeFileCheckInput): Promise<MakeFileCheckResult>;
    /** Copies the results of one check's lines onto the lines of another that read the same. */
    carryChecks(fromTargetId: string, toTargetId: string): number;
  };
  log: Pick<Logger, "warn">;
}

export function createKeptResults(options: KeptResultsOptions) {
  const { fileChecks } = options;
  const { content } = fileChecks;
  const going = new Map<string, Promise<void>>();
  /** When each check's newest result landed, null with none, so its document is decoded once. */
  const newestResults = new Map<string, { updatedAt: string; at: string | null }>();

  const newestResultOf = ({ targetId, updatedAt }: FileCheck): string | null => {
    const known = newestResults.get(targetId);
    if (known?.updatedAt === updatedAt) return known.at;
    const at = content.read(targetId, (blocks) =>
      newestCheckedAt(
        blocks,
        ({ state, judgedWith }) => LANDED.has(state) && judgedWith?.file !== undefined,
      ),
    );
    newestResults.set(targetId, { updatedAt, at });
    return at;
  };

  /** The check whose results are the newest; of two with the same, the one made last. */
  const newestCheckOf = (checks: readonly FileCheck[]): FileCheck | null => {
    let newest: { check: FileCheck; at: string; order: number } | null = null;
    const bySaved = checks
      .map((check, order) => ({ check, order }))
      .sort((a, b) => (a.check.updatedAt < b.check.updatedAt ? 1 : -1));
    for (const { check, order } of bySaved) {
      // A result is saved no earlier than it landed, so no check saved before this one is newer.
      if (newest && check.updatedAt < newest.at) break;
      const at = newestResultOf(check);
      if (at === null) continue;
      if (!newest || at > newest.at || (at === newest.at && order < newest.order)) {
        newest = { check, at, order };
      }
    }
    return newest?.check ?? null;
  };

  async function keep(documentId: string, contentHash: string): Promise<void> {
    const document = options.document(documentId);
    if (document.contentHash !== contentHash) return;
    const earlier = fileChecks.ofDocuments([documentId]);
    const before = newestCheckOf(earlier);
    if (!before) return;
    const release = fileChecks.hold(before.targetId);
    try {
      const made = await options.checks.makeCheck({
        documentId,
        contentHash,
        ...(document.kind === "xlsx" && { allSheets: true }),
      });
      if (!made.ok) return;
      const carry = () => {
        options.checks.carryChecks(before.targetId, made.targetId);
        carryRun(content, before.targetId, made.targetId);
        if (!made.adopted) fileChecks.setUntouched(made.targetId);
      };
      if (content.batch) content.batch(made.targetId, carry);
      else carry();
      // Each keep removes the one before, so only the check made last can still be one.
      const last = earlier[0];
      if (last && fileChecks.isUntouched(last.targetId)) {
        fileChecks.removeUntouched(last.targetId);
        newestResults.delete(last.targetId);
      }
    } finally {
      release();
    }
  }

  /**
   * Resolves once the results of the version before that still speak for this one are on it; at
   * once for a version that has a check, or a file never checked. Never rejects: without them the
   * file is checked whole, as a new one is.
   */
  return (documentId: string, contentHash: string): Promise<void> => {
    const key = `${documentId}:${contentHash}`;
    const running = going.get(key);
    if (running) return running;
    if (fileChecks.find(documentId, contentHash)) return Promise.resolve();
    const run = keep(documentId, contentHash)
      .catch((error: unknown) => {
        if (error instanceof NotFoundError) return;
        options.log.warn("checks.keptResults.failed", {
          documentId,
          error: error instanceof Error ? error.name : "unknown",
        });
      })
      .finally(() => going.delete(key));
    going.set(key, run);
    return run;
  };
}
