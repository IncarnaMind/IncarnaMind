/**
 * A checked file read again, by a newer IncarnaMind or once its scans are (#5046): its check holds
 * the lines of the earlier reading, which its pages may no longer show. As with a new version
 * (./keptResults), the check is made again from what is read now, each line that reads the same
 * keeps its result, and the rest wait for the User to press Check. The check keeps its id.
 */
import { readMindCheck } from "../../../shared/mindCheck";
import {
  readOtherwiseSince,
  readVerification,
  writeVerification,
} from "../../../shared/verification";
import { type Document, MIND_SETTINGS_FIELD } from "../../api";
import { carryRun } from "./carryRun";
import type { FileCheck, FileChecks } from "./fileChecks";
import { hasCheckingMark, markedSentences } from "./sentences";
import { type MakeFileCheckInput, type MakeFileCheckResult, READ } from "./verifyUnits";

export interface ReadAgainOptions {
  fileChecks: Pick<
    FileChecks,
    | "ofTarget"
    | "content"
    | "hold"
    | "isUntouched"
    | "setUntouched"
    | "removeUntouched"
    | "putReading"
  >;
  document(documentId: string): Pick<Document, "contentHash" | "kind" | "status" | "stillReading">;
  checks: {
    makeCheck(input: MakeFileCheckInput): Promise<MakeFileCheckResult>;
    carryChecks(fromTargetId: string, toTargetId: string, readAgain?: true): number;
  };
  /** When the text of a Document's version was last read; null where none is kept. */
  lastReadAt(documentId: string, contentHash: string): string | null;
  /** Whether something is checking what this target holds. */
  running(targetId: string): boolean;
  /** The results of a check that need a look, by id. */
  needLook(targetId: string): readonly string[];
  now(): string;
}

/**
 * Whether all of a Document's text is read. A scan's page still to read has none of the words its
 * results are on, so its check stays as it is until the page is read.
 */
export const isRead = ({
  status,
  stillReading,
}: Pick<Document, "status" | "stillReading">): boolean => READ.includes(status) && !stillReading;

export function createReadAgain(options: ReadAgainOptions) {
  const { fileChecks } = options;
  const { content } = fileChecks;
  /** The readings no check could be made of, not tried again until the app starts again. */
  const unreadable = new Set<string>();
  /** One at a time: each holds two checks decoded. */
  let last: Promise<void> = Promise.resolve();

  const readingOf = ({ itemId, version, createdAt, targetId }: FileCheck): string | null => {
    const at = options.lastReadAt(itemId, version);
    const reading = `${targetId} ${at}`;
    return at !== null && at > createdAt && !unreadable.has(reading) ? reading : null;
  };

  const busy = (targetId: string) =>
    options.running(targetId) || content.read(targetId, hasCheckingMark);

  const idsIn = (targetId: string) =>
    content.read(targetId, (blocks) => markedSentences(blocks).map(({ check }) => check.id));

  /** How the check was asked for: a workbook's one sheet, or a range of it, stays that. */
  const asked = (targetId: string, kind: Document["kind"]) => {
    if (kind !== "xlsx") return {};
    const workbook = content.readSettings(targetId, readVerification)?.workbook;
    return workbook?.sheet
      ? { sheet: workbook.sheet, ...(workbook.range !== null && { range: workbook.range }) }
      : { allSheets: true };
  };

  async function make(check: FileCheck, reading: string): Promise<void> {
    const { targetId, itemId: documentId, version: contentHash } = check;
    const document = options.document(documentId);
    if (document.contentHash !== contentHash || !isRead(document) || busy(targetId)) return;
    const release = fileChecks.hold(targetId);
    try {
      const made = await options.checks.makeCheck({
        documentId,
        contentHash,
        ...asked(targetId, document.kind),
        readAgain: true,
      });
      if (!made.ok) {
        if (made.reason !== "unreadable" || !made.versionChanged) unreadable.add(reading);
        return;
      }
      // Checked, changed or read once more meanwhile: it is done the next time it is looked at.
      const now = fileChecks.ofTarget(targetId);
      if (now?.updatedAt !== check.updatedAt || readingOf(now) !== reading || busy(targetId)) {
        fileChecks.removeUntouched(made.targetId);
        return;
      }
      const left = carry(targetId, made.targetId);
      fileChecks.putReading(targetId, made.targetId, left);
    } finally {
      release();
    }
  }

  /** Whether something of the earlier reading has no place in this one. */
  function carry(from: string, to: string): boolean {
    const untouched = fileChecks.isUntouched(from);
    const carryAll = () => {
      options.checks.carryChecks(from, to, true);
      carryRun(content, from, to, true);
      const taken = new Set(idsIn(to));
      const left = idsIn(from).filter((id) => !taken.has(id));
      const findings = options.needLook(from).filter((id) => !taken.has(id)).length;
      const run = content.readSettings(from, readMindCheck);
      const count =
        findings + readOtherwiseSince(content.readSettings(from, readVerification), run);
      if (count > 0) {
        content.edit(to, ({ doc }) => {
          const settings = doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
          const verification = settings && readVerification(settings);
          if (settings && verification)
            writeVerification(settings, {
              ...verification,
              readOtherwise: { count, at: options.now() },
            });
        });
      }
      if (untouched) fileChecks.setUntouched(to);
      return left.length > 0 && !untouched;
    };
    return content.batch ? content.batch(to, carryAll) : carryAll();
  }

  return {
    /** Whether the file was read again since its check was made, so `renew` has something to do. */
    since: (check: FileCheck): boolean => readingOf(check) !== null,

    renew(check: FileCheck): Promise<void> {
      const run = last.then(async () => {
        const now = fileChecks.ofTarget(check.targetId);
        const reading = now && readingOf(now);
        if (now && reading) await make(now, reading);
      });
      last = run.catch(() => {});
      return run;
    },
  };
}
