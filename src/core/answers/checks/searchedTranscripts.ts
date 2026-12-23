import type { CheckedVersion, Citation } from "../../api";
import type { JudgedSentence } from "./judgedOutside";

const TASKS_KEPT = 200;

/** Drops the oldest entries of a map kept per run or per task. */
export function capMap<V>(map: Map<string, V>, most: number): void {
  for (const oldest of map.keys()) {
    if (map.size <= most) return;
    map.delete(oldest);
  }
}

/** What IncarnaMind's own search covered for a sentence beside the scope its check names (#5036). */
export interface TranscriptSearched {
  /** The Note's own Transcripts, at the version searched. */
  transcripts?: readonly CheckedVersion[];
}

/** A Note's own Transcript as it is now; `recording`: lines are still added to it. */
export interface NoteTranscript extends CheckedVersion {
  recording: boolean;
}

/** The versions a result rests on: those it quotes, or for one found nowhere the Transcripts searched. */
export function versionsRead(
  { verdict, transcripts = [] }: JudgedSentence,
  evidence: readonly Citation[],
): CheckedVersion[] {
  const foundNowhere =
    evidence.length === 0 && (verdict === "not-found" || verdict === "nothing-to-check");
  return foundNowhere
    ? [...transcripts]
    : evidence.map(({ documentId, contentHash }) => ({ documentId, contentHash }));
}

/**
 * The Transcripts IncarnaMind searched for a task's sentences before handing their Passages over,
 * so a sentence found nowhere can say so (#5036). `transcriptsOf`: a Note's own, as they are now.
 */
export function createSearchedTranscripts(transcriptsOf: (mindId: string) => NoteTranscript[]) {
  const byTask = new Map<string, readonly CheckedVersion[]>();
  return {
    /** Reads the versions before the search, which may see a Transcript change; kept once it was used. */
    searching(mindId: string, task: string, documentIds: ReadonlySet<string>): () => void {
      const transcripts = transcriptsOf(mindId).flatMap(({ documentId, contentHash }) =>
        documentIds.has(documentId) ? [{ documentId, contentHash }] : [],
      );
      return () => {
        if (transcripts.length === 0) return;
        byTask.set(task, transcripts);
        capMap(byTask, TASKS_KEPT);
      };
    },
    /** The results of a report, each with what was searched for it that hasn't changed since, but for the lines a meeting adds as it records (#5048). */
    withSearched(
      mindId: string,
      task: string,
      judged: readonly JudgedSentence[],
    ): readonly JudgedSentence[] {
      const then = byTask.get(task);
      if (!then) return judged;
      const now = new Map(transcriptsOf(mindId).map((each) => [each.documentId, each]));
      const transcripts = then.filter(({ documentId, contentHash }) => {
        const transcript = now.get(documentId);
        return transcript?.contentHash === contentHash || transcript?.recording === true;
      });
      return transcripts.length === 0 ? judged : judged.map((each) => ({ ...each, transcripts }));
    },
  };
}
