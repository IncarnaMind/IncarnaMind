import type { Editor } from "@tiptap/core";
import { useSyncExternalStore } from "react";
import type { CitationAttributes, RecheckResult, UpdateCitationTarget } from "../../core/api";
import { whereQuoteStands } from "../../shared/citations";
import { citationSentenceSpan } from "./editor/citationSentence";

export interface OwnAiCitationUpdate {
  documentId: string;
  documentName: string;
  newQuote: string | null;
  target?: UpdateCitationTarget;
  updatingKey?: string | null;
}

const activeUpdates = new Set<string>();
const updateListeners = new Set<() => void>();

function notifyActiveUpdates(): void {
  for (const listener of updateListeners) listener();
}

export function startCitationUpdate(key: string | null): boolean {
  if (key === null) return true;
  if (activeUpdates.has(key)) return false;
  activeUpdates.add(key);
  notifyActiveUpdates();
  return true;
}

export function finishCitationUpdate(key: string | null): void {
  if (key === null || !activeUpdates.delete(key)) return;
  notifyActiveUpdates();
}

export function citationUpdateKey(
  mindId: string | null,
  attributes: Partial<Pick<CitationAttributes, "id" | "documentId" | "contentHash" | "quote">>,
): string | null {
  if (!mindId) return null;
  if (attributes.id) return `${mindId}:id:${attributes.id}`;
  if (attributes.documentId) {
    return `${mindId}:q:${attributes.documentId}:${attributes.contentHash ?? ""}:${attributes.quote ?? ""}`;
  }
  return null;
}

export function useCitationUpdating(
  mindId: string | null,
  attributes: Partial<Pick<CitationAttributes, "id" | "documentId" | "contentHash" | "quote">>,
): boolean {
  const key = citationUpdateKey(mindId, attributes);
  return useSyncExternalStore(
    (listener) => {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },
    () => key !== null && activeUpdates.has(key),
  );
}

export function ownAiUpdateOf(input: {
  editor: Editor;
  mindId: string | null;
  pos: number | undefined;
  attributes: CitationAttributes;
  documentId: string;
  documentName: string;
  newQuote: string | null;
  lookedAt: string | null;
}): OwnAiCitationUpdate {
  const { editor, mindId, pos, attributes, documentId, documentName, newQuote, lookedAt } = input;
  const span = pos === undefined ? null : citationSentenceSpan(editor.state.doc, pos);
  const target: UpdateCitationTarget | undefined =
    span && lookedAt
      ? {
          ...span,
          documentId,
          newContentHash: lookedAt,
          ...(attributes.id && { citationId: attributes.id }),
        }
      : undefined;
  return {
    documentId,
    documentName,
    newQuote,
    target,
    updatingKey: citationUpdateKey(mindId, attributes),
  };
}

/** Whether a stale Citation's quote was removed in the Document's current version (#4285). */
export function citationQuoteGone(
  attributes: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: RecheckResult | "failed" | null,
  lookedAt: string | null,
): boolean {
  return (
    lookedAt !== null &&
    recheck !== null &&
    recheck !== "failed" &&
    !("keptInside" in recheck) &&
    !recheck.changed &&
    whereQuoteStands(attributes, recheck)?.standing === "gone"
  );
}
