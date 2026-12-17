import type { MessageKey } from "../../shared/i18n";
import type { ReportCiteOutcome } from "./reportCiteOutcome";

/** Documents a sentence cited that changed since read, and the files their new versions are in. */
export interface ChangedCite {
  documents: readonly string[];
  files?: readonly string[];
}

/** The line telling the AI how to read again the Documents a report's sentences cited (#4392). */
export function changedCitesKey(changed: readonly ChangedCite[]): MessageKey {
  const one = changed.length === 1;
  // Where Documents are files, the changed ones are laid out again and read from there.
  if (changed.some((each) => (each.files ?? []).length > 0)) {
    return one ? "agents.check.changedFiles.one" : "agents.check.changedFiles";
  }
  return one ? "agents.check.changedCites.one" : "agents.check.changedCites";
}

/**
 * One report's file quotes that met a newer version of their Document than the AI read. A Note's
 * conversation can read a Document only as a file, so each such Document is laid out again, once
 * for the report, and its sentences name the file to read again (#4392).
 */
export function createMovedFiles(
  layOutAgain: ((documentIds: readonly string[]) => Promise<ReadonlyMap<string, string>>) | null,
) {
  const moved = new Set<string>();
  const bySentence = new Map<number, readonly string[]>();
  let files: ReadonlyMap<string, string> = new Map();
  return {
    track<Q>(resolve: (quote: Q) => ReportCiteOutcome): (quote: Q) => ReportCiteOutcome {
      return (quote) => {
        const outcome = resolve(quote);
        if (outcome.kind === "changed" && outcome.documentId !== null) {
          moved.add(outcome.documentId);
        }
        return outcome;
      };
    },
    sentence(n: number, outcomes: readonly ReportCiteOutcome[]): void {
      const ids = outcomes.flatMap((outcome) =>
        outcome.kind === "changed" && outcome.documentId !== null && moved.has(outcome.documentId)
          ? [outcome.documentId]
          : [],
      );
      if (ids.length > 0) bySentence.set(n, ids);
    },
    async layOut(): Promise<void> {
      if (moved.size > 0 && layOutAgain) files = await layOutAgain([...moved]);
    },
    changed(n: number, documents: readonly string[]): ChangedCite {
      const laidOut = (bySentence.get(n) ?? []).flatMap((id) => {
        const file = files.get(id);
        return file === undefined ? [] : [file];
      });
      return { documents, ...(laidOut.length > 0 && { files: laidOut }) };
    },
  };
}

/**
 * Why a conversation's Note has no Documents left to check against, when the Documents its files
 * held went while it ran: deleted, else no longer shared. Null when it never had any (#4392).
 */
export function goneDocumentsKey(
  documentsLaidOut: (() => readonly { documentId: string; name: string }[]) | undefined,
  liveDocuments: () => readonly { id: string }[],
): { key: MessageKey; names: string[] } | null {
  const laidOut = documentsLaidOut?.() ?? [];
  if (laidOut.length === 0) return null;
  const live = new Set(liveDocuments().map((each) => each.id));
  const deleted = laidOut.filter((each) => !live.has(each.documentId));
  return deleted.length > 0
    ? { key: "agents.check.documentsDeleted", names: deleted.map((each) => each.name) }
    : { key: "agents.check.documentsUnshared", names: laidOut.map((each) => each.name) };
}
