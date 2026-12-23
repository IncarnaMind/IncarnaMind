/** A file's check is of what the file holds as it is pressed, never of the text read before. */
import type { MessageKey } from "../../../shared/i18n/types";
import type { Document, FileCheckMade } from "../../api";
import type { createSavedAgain, SearchedDocuments } from "../../documents/savedAgain";
import { InvalidInputError } from "../../errors";
import type { FileChecks } from "./fileChecks";

const HELD_MS = 5_000;
const HELD_AGAIN_MS = 500;

/** The file was saved again, and what it holds now couldn't be read: nothing is checked. */
export type FileSavedAgain = Extract<FileCheckMade, { reason: "saved-again" }>;

type SaidOfFile = FileSavedAgain["why"] | "read";

/** A check an outside AI starts: of what, and from which Note's scope it reads. */
export interface CheckToStart {
  targetId: string;
  scopeMindId: string;
  allDocuments: boolean;
}

export interface CheckedFileNowDeps {
  fileChecks: Pick<FileChecks, "ofTarget">;
  document(documentId: string): Document;
  isLive(documentId: string): boolean;
  /** The file an agent handed over, where the agent keeps it; null for any other Document. */
  handed(
    documentId: string,
  ): { readAgain(documentId: string): Promise<unknown>; held(documentId: string): boolean } | null;
  /** Reads the file of any other Document again (../../documents/savedAgain). */
  savedAgain: Pick<ReturnType<typeof createSavedAgain>, "readAgain" | "settled">;
  searched(mindId: string, allDocuments: boolean): ReturnType<SearchedDocuments>;
  say(key: MessageKey, values: Record<string, string>): string;
  sleep(ms: number): Promise<void>;
  signal: AbortSignal;
}

export type CheckedFileNow = ReturnType<typeof createCheckedFileNow>;

export function createCheckedFileNow(deps: CheckedFileNowDeps) {
  const savedAgain = (documentId: string, why: FileSavedAgain["why"]): FileSavedAgain => ({
    ok: false,
    reason: "saved-again",
    name: deps.document(documentId).name,
    why,
  });

  /** Reads the file again if it was saved since; resolves with why that couldn't be done. */
  async function readAgain(documentId: string, stop?: AbortSignal): Promise<FileSavedAgain | null> {
    const handed = deps.handed(documentId);
    if (handed) {
      const from = Date.now();
      for (;;) {
        await handed.readAgain(documentId);
        deps.signal.throwIfAborted();
        if (stop?.aborted || !handed.held(documentId)) break;
        if (Date.now() - from >= HELD_MS) return savedAgain(documentId, "held");
        await deps.sleep(HELD_AGAIN_MS);
      }
    }
    const why = await deps.savedAgain.readAgain(documentId, stop);
    if (stop?.aborted) return null;
    deps.signal.throwIfAborted();
    return why && savedAgain(documentId, why === "saving" ? "held" : why);
  }

  /** Why part of a file isn't to be checked, by its check's target: null when it may be. */
  async function outdated(
    targetId: string,
    stop?: AbortSignal,
  ): Promise<{ key: `error.check.savedAgain.${SaidOfFile}`; values: { name: string } } | null> {
    const check = deps.fileChecks.ofTarget(targetId);
    if (check?.kind !== "document" || !deps.isLive(check.itemId)) return null;
    // An older version, opened to be looked at, is checked as it was.
    if (deps.document(check.itemId).contentHash !== check.version) return null;
    const refused = await readAgain(check.itemId, stop);
    if (stop?.aborted) return null;
    const { contentHash, name } = deps.document(check.itemId);
    const why = refused?.why ?? (contentHash === check.version ? null : "read");
    return why && { key: `error.check.savedAgain.${why}`, values: { name } };
  }

  return {
    readAgain,

    /** Throws when the file was saved again: its new text can't be read, or isn't the target's. */
    async require(targetId: string, stop?: AbortSignal): Promise<void> {
      const said = await outdated(targetId, stop);
      if (said) throw new InvalidInputError({ key: said.key, values: said.values });
    },

    /**
     * As an outside AI starts a check: the files saved again that it searches are read first.
     * Resolves with what it is told when the file it checks was saved again.
     */
    async outside(
      { targetId, scopeMindId, allDocuments }: CheckToStart,
      stop?: AbortSignal,
    ): Promise<string | null> {
      const said = await outdated(targetId, stop);
      if (said) return deps.say(said.key, said.values);
      await deps.savedAgain.settled(stop, () => deps.searched(scopeMindId, allDocuments));
      return null;
    },
  };
}
