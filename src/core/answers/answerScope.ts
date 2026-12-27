import type { ProviderError } from "../api";
import { ChatNotReadyError } from "../errors";
import { classifyProviderError } from "../providers/providerErrors";
import { type AnswerDocuments, documentNamedAmong } from "./citations";
import type { DocumentsForAnswers } from "./index";

/** The Documents one Answer searches: those of its Question's Search scope, or all of them (null). */
export function inScope(
  documents: DocumentsForAnswers,
  documentIds: readonly string[] | null,
): AnswerDocuments {
  return {
    searchableCount: () => documents.searchableCount(documentIds),
    search: (query, signal, within, options) =>
      documents.search(query, within ?? documentIds, signal, options),
    citationSource: (passageId) => documents.citationSource(passageId),
    pageTexts: (documentId, contentHash, from, to) =>
      documents.pageTexts(documentId, contentHash, from, to),
    documentDate: (documentId) => documents.documentDate(documentId),
    speakers: (documentId) => documents.speakers?.(documentId) ?? null,
    callOf: (documentId) => documents.callOf?.(documentId) ?? null,
    passage: (passageId) => documents.passage(passageId),
    passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
    passagesCovering: (documentId, from, to, overlapping) =>
      documents.passagesCovering(documentId, from, to, overlapping),
    documentNamed: (name) => documentNamedAmong(documents.searchableBySize(documentIds), name),
    annotationText: (query, within) => documents.highlightText(within ?? documentIds, query),
  };
}

/** Why a model couldn't be prepared, as the kind of error the Answer shows. */
export function failureOf(error: unknown): ProviderError {
  if (error instanceof ChatNotReadyError) {
    const { reason } = error.readiness;
    const kind =
      reason === "consent-declined" || reason === "local-mode"
        ? reason
        : reason === "api-key-unreadable"
          ? "api-key-unreadable"
          : reason === "missing-api-key"
            ? "auth"
            : "model";
    return { kind, message: error.message };
  }
  return classifyProviderError(error);
}
