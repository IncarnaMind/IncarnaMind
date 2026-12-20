import type { Mind } from "../../core/api";
import { useChecks } from "./checks";
import { useNewestHandedFile } from "./homeFile";
import { chooseHomeNextStep, type HomeSavedWord } from "./homeNextStep";
import type { NoteReading } from "./noteState";
import { allExamples, isOwnDocument, useAppStore } from "./store";

/**
 * Home's next step from the data Home already has: the User's most recently updated own note,
 * the file their AI handed over last, and the state of their notes. Null while that is not known.
 */
export function useHomeNextStep(
  minds: readonly Mind[],
  notes: ReadonlyMap<string, NoteReading>,
  exported: boolean,
  saved: HomeSavedWord | null,
) {
  const file = useNewestHandedFile();
  const running = useChecks((state) => state.running);
  const problems = useChecks((state) => state.problems);
  const hasDocuments = useAppStore((state) =>
    state.documents.some((document) => isOwnDocument(document, allExamples(state))),
  );
  const latest = minds[0];
  // Still reading that note, or its content this version can't read: no step rather than a wrong one.
  const reading = latest ? notes.get(latest.id) : undefined;
  if (latest && !reading) return null;
  return chooseHomeNextStep({
    hasDocuments,
    file,
    note:
      latest && reading
        ? {
            mind: latest,
            health: reading.health,
            state: reading.state,
            busy: running[latest.id] !== undefined,
            problem: problems[latest.id] !== undefined,
          }
        : null,
    exported,
    saved,
  });
}
