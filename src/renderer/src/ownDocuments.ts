import { useMemo } from "react";
import type { Document } from "../../core/api";
import { isListedDocument } from "./meetingTranscript";
import { allExamples, isExampleDocument, useAppStore } from "./store";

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
