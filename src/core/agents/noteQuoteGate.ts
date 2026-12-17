import type * as Y from "yjs";
import { isLibraryDocumentId } from "../../shared/libraryFacts";
import type { SourceDocument } from "../../shared/sources";
import { checkedSentences } from "../answers/checks/sentences";
import type { AskedSentence } from "../api";
import {
  candidatesOfPart,
  canShowPassage,
  createWallGate,
  evaluateSentenceMarkWall,
  soleCandidates,
} from "../checkRecord/wallGate";

/**
 * Creates live Document-sharing and wall-gating checks for Fix and update-citation quotes (#4059, #822).
 */
export function createNoteQuoteGate(deps: {
  liveDocuments(): readonly SourceDocument[];
  readableDocumentIds(pairingId: string, mindId: string, documentIds: string[]): readonly string[];
  mayRecheckIn(mindId: string, documentId: string): boolean;
  walledFolderName(documentId: string): string | null;
  hasWallOutside(mindId: string): boolean;
  lastDeletedAt(): string | null;
  peekMind<T>(mindId: string, look: (fragment: Y.XmlFragment) => T): T;
}) {
  const wallGateFor = (pairingId: string, mindId: string) => {
    const liveDocs = deps.liveDocuments();
    const readableIds = deps.readableDocumentIds(
      pairingId,
      mindId,
      liveDocs.map((each) => each.id),
    );
    return createWallGate({
      documents: liveDocs,
      reach: new Set(readableIds),
      keptInside: (documentId) =>
        deps.mayRecheckIn(mindId, documentId) ? null : (deps.walledFolderName(documentId) ?? ""),
      hasWall: deps.hasWallOutside(mindId),
      lastDeletedAt: deps.lastDeletedAt(),
    });
  };

  const allowDocumentQuote = (
    pairingId: string,
    mindId: string,
    documentId: string | undefined,
  ): boolean => {
    if (!documentId || documentId.trim() === "" || isLibraryDocumentId(documentId)) return false;
    return canShowPassage({ documentId }, wallGateFor(pairingId, mindId));
  };

  const fixQuoteVerifiable = (mindId: string, sentence: AskedSentence): boolean => {
    if (!sentence.checkId) return false;
    return deps.peekMind(mindId, (fragment) =>
      checkedSentences(fragment).some((each) => each.check.id === sentence.checkId),
    );
  };

  const allowFixQuote = (pairingId: string, mindId: string, sentence: AskedSentence): boolean => {
    const gate = wallGateFor(pairingId, mindId);
    if (gate.seesAllDocuments) {
      if (!sentence.checkId) return false;
      return deps.peekMind(mindId, (fragment) => {
        const marked = checkedSentences(fragment).find(
          (each) => each.check.id === sentence.checkId,
        );
        if (!marked) return false;
        const markWall = evaluateSentenceMarkWall(fragment.doc, marked.check, gate);
        if (markWall.withholdReason || markWall.candidatesBlocked) return false;
        return marked.citations.every((cite) => canShowPassage(cite, gate));
      });
    }
    if (!sentence.checkId) return false;
    return deps.peekMind(mindId, (fragment) => {
      const marked = checkedSentences(fragment).find((each) => each.check.id === sentence.checkId);
      if (!marked) return false;
      const markWall = evaluateSentenceMarkWall(fragment.doc, marked.check, gate);
      if (markWall.withholdReason || markWall.candidatesBlocked) return false;
      if (!marked.citations.every((cite) => canShowPassage(cite, gate))) return false;
      const wanted = sentence.quote?.trim().replace(/\s+/g, " ") ?? "";
      if (wanted === "") return true;
      const solePart = marked.check.parts?.length === 1 ? (marked.check.parts[0] ?? null) : null;
      const currentQuotes: string[] = [];
      const pushQuote = (raw: unknown) => {
        if (typeof raw !== "string") return;
        const normalized = raw.trim().replace(/\s+/g, " ");
        if (normalized !== "") currentQuotes.push(normalized);
      };
      pushQuote(marked.check.evidence?.quote);
      pushQuote(marked.check.unsupported?.quoted?.quote);
      for (const part of marked.check.parts ?? []) {
        for (const candidate of candidatesOfPart(part)) pushQuote(candidate.citation.quote);
      }
      for (const candidate of soleCandidates(marked.check, solePart)) {
        pushQuote(candidate.citation.quote);
      }
      const citeQuotes = marked.citations
        .map((cite) => cite.quote)
        .filter((value): value is string => typeof value === "string" && value.trim() !== "");
      for (const quote of citeQuotes) pushQuote(quote);
      if (citeQuotes.length > 1) pushQuote(citeQuotes.join(" "));
      return currentQuotes.some(
        (candidate) =>
          candidate === wanted || (wanted.length >= 200 && candidate.startsWith(wanted)),
      );
    });
  };

  return { allowDocumentQuote, allowFixQuote, fixQuoteVerifiable };
}
