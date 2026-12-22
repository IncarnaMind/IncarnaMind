/**
 * A checked file's results, kept when a new version of it is read (#4972), as a Note keeps the ones
 * an edit doesn't touch: the check of the new version is made from its text, and each line that
 * reads as it did, with what it was checked with, takes its result over (`carryChecks`). Nothing is
 * asked of an AI; the next check asks about the rest.
 */
import type * as Y from "yjs";
import { readMindCheck, sentenceKey, writeMindCheck } from "../../../shared/mindCheck";
import { verificationOf } from "../../../shared/verification";
import {
  type Document,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../api";
import { NotFoundError } from "../../errors";
import type { Logger } from "../../logger";
import type { CheckContent, FileChecks } from "./fileChecks";
import { markedSentences } from "./sentences";
import { fileCheckLines } from "./standing";
import type { MakeFileCheckInput, MakeFileCheckResult } from "./verify";

/** The states of a result a check landed. */
export const LANDED: ReadonlySet<string> = new Set(["supported", "unsupported", "contradicted"]);

export interface KeptResultsOptions {
  fileChecks: Pick<FileChecks, "find" | "ofDocuments" | "content">;
  document(documentId: string): Document;
  makeCheck(input: MakeFileCheckInput): Promise<MakeFileCheckResult>;
  /** Copies the results of one check's lines onto the lines of another that read the same. */
  carryChecks(fromTargetId: string, toTargetId: string): number;
  log: Pick<Logger, "warn">;
}

/** The last run as the new version's: when it was, and what it found to make no claim or left out. */
function carryRun(content: CheckContent, from: string, to: string): void {
  const { run, records } = content.readSettings(from, (settings) => ({
    run: readMindCheck(settings),
    records: [MIND_CHECK_READ_FIELD, MIND_CHECK_UNREAD_FIELD].map(
      (field) => [field, settings.doc?.getMap(field).toJSON() ?? {}] as const,
    ),
  }));
  content.edit(to, (blocks: Y.XmlFragment) => {
    const { doc } = blocks;
    const verification = doc && verificationOf(doc);
    if (!doc || !verification) return;
    for (const [field, entries] of records) {
      const map = doc.getMap(field);
      for (const [key, value] of Object.entries(entries)) if (!map.has(key)) map.set(key, value);
    }
    if (!run) return;
    const keys = new Set(
      fileCheckLines(blocks, verification).flatMap(({ text, said }) => [
        sentenceKey(text),
        sentenceKey(said),
      ]),
    );
    const here = (each: readonly string[] | undefined) =>
      (each ?? []).filter((key) => keys.has(key));
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    writeMindCheck(settings, {
      ...run,
      skipped: [...new Set([...(readMindCheck(settings)?.skipped ?? []), ...here(run.skipped)])],
      unexamined: here(run.unexamined),
      unchecked: here(run.unchecked),
      uncheckedBlocks: [],
    });
  });
}

export function createKeptResults(options: KeptResultsOptions) {
  const { fileChecks } = options;
  const { content } = fileChecks;
  const going = new Map<string, Promise<void>>();

  const holdsResults = (targetId: string): boolean =>
    content.read(targetId, (blocks) =>
      markedSentences(blocks).some(
        ({ check }) => LANDED.has(check.state) && check.judgedWith?.file !== undefined,
      ),
    );

  async function keep(documentId: string, contentHash: string): Promise<void> {
    const document = options.document(documentId);
    if (document.contentHash !== contentHash) return;
    const before = fileChecks
      .ofDocuments([documentId])
      .find(({ targetId }) => holdsResults(targetId));
    if (!before) return;
    const made = await options.makeCheck({
      documentId,
      contentHash,
      ...(document.kind === "xlsx" && { allSheets: true }),
    });
    if (!made.ok) return;
    const carry = () => {
      options.carryChecks(before.targetId, made.targetId);
      carryRun(content, before.targetId, made.targetId);
    };
    if (content.batch) content.batch(made.targetId, carry);
    else carry();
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
