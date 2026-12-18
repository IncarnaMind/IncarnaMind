import { useMemo } from "react";
import type { Document } from "../../core/api";
import { isListedDocument } from "./meetingTranscript";
import { type AppState, allExamples, isExampleDocument, isOwnDocument, useAppStore } from "./store";

/** The User's own Documents: the examples' left out. */
export function useOwnDocuments(): readonly Document[] {
  const documents = useAppStore((state) => state.documents);
  const examples = useAppStore((state) => state.examples);
  const otherExamples = useAppStore((state) => state.otherExamples);
  return useMemo(
    () => documents.filter((each) => isOwnDocument(each, allExamples({ examples, otherExamples }))),
    [documents, examples, otherExamples],
  );
}

/** Whether a Document, by id, belongs to an example. */
export function useIsExampleDocument(): (documentId: string) => boolean {
  const documents = useAppStore((state) => state.documents);
  const examples = useAppStore((state) => state.examples);
  const otherExamples = useAppStore((state) => state.otherExamples);
  return useMemo(() => {
    const made = allExamples({ examples, otherExamples });
    const ids = new Set(
      documents.filter((each) => isExampleDocument(each, made)).map((each) => each.id),
    );
    return (documentId) => ids.has(documentId);
  }, [documents, examples, otherExamples]);
}

/** Every Document with a row of its own: a Meeting's Transcript is its Note's (#2528). */
export function useListedDocuments(): readonly Document[] {
  const documents = useAppStore((state) => state.documents);
  return useMemo(() => documents.filter(isListedDocument), [documents]);
}

/**
 * Whether a Document of the User's own carries a Tag. Before one does, nothing
 * names Tags: not the sidebar's section, and not the footer's asking for a
 * model (#1942). The examples' own Tags are not the User's.
 */
export const ownsATag = (state: Pick<AppState, "documents" | "examples" | "otherExamples">) =>
  state.documents.some((each) => each.tags.length > 0 && isOwnDocument(each, allExamples(state)));
