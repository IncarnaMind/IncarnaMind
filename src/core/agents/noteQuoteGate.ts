import type * as Y from "yjs";
import { translate } from "../../shared/i18n";
import { isLibraryDocumentId } from "../../shared/libraryFacts";
import { comparableSentence } from "../../shared/sentences";
import type { SourceDocument } from "../../shared/sources";
import { checkedSentences, everySentence } from "../answers/checks/sentences";
import type { AskedSentence } from "../api";
import { enclosingWalledAnalysisTable, walledDetailOfSpan } from "../checkRecord/analysisWall";
import {
  candidatesOfPart,
  canShowPassage,
  createWallGate,
  evaluateSentenceMarkWall,
  type SentenceMarkWall,
  soleCandidates,
  type WallGate,
} from "../checkRecord/wallGate";
import { withheldDocumentLabel } from "../checkRecord/withheldLabel";
import { gatedFileRow, gatedSentenceText } from "./noteQuoteText";
import { requestSentences } from "./requestSentences";

const requestWords = (text: string) =>
  comparableSentence(text).replace(/\s+([.,;:!?。，；：！？])/gu, "$1");

/**
 * A mark's quote is its cited Document's own words, and that Document is checked against the wall
 * by name. So reads nobody recorded, as for every check a program reports over its own connection,
 * keep the quote only from a reader that can't see every Document; the mark's reason, which may
 * rest on a Document since deleted, is hidden from more readers than that (#4080).
 */
function quoteWithheld(markWall: SentenceMarkWall, gate: WallGate): boolean {
  return (
    markWall.candidatesBlocked ||
    markWall.walledFolders.size > 0 ||
    markWall.hasOutsideReach ||
    markWall.hasGoneUnderWall ||
    (markWall.unproven && !gate.seesAllDocuments)
  );
}

/**
 * Creates live Document-sharing and wall-gating checks for Fix and update-citation quotes (#4059, #822).
 */
export function createNoteQuoteGate(deps: {
  liveDocuments(): readonly SourceDocument[];
  readableDocumentIds(pairingId: string, mindId: string, documentIds: string[]): readonly string[];
  mayRecheckIn(mindId: string, documentId: string): boolean;
  walledFolderName(documentId: string): string | null;
  hasWallOutside(mindId: string): boolean;
  hasUnreadableWall?(pairingId: string, mindId: string): boolean;
  language?(): "en" | "zh-CN";
  peekMind<T>(mindId: string, look: (fragment: Y.XmlFragment) => T): T;
}) {
  const gatesFor = (pairingId: string, mindId: string) => {
    const liveDocs = deps.liveDocuments();
    const readableIds = deps.readableDocumentIds(
      pairingId,
      mindId,
      liveDocs.map((each) => each.id),
    );
    const readable = new Set(readableIds);
    const hasWall = deps.hasUnreadableWall?.(pairingId, mindId) ?? deps.hasWallOutside(mindId);
    const open = (documentId: string) =>
      readable.has(documentId) || deps.mayRecheckIn(mindId, documentId);
    return {
      gate: createWallGate({
        documents: liveDocs,
        reach: readable,
        keptInside: (documentId) =>
          open(documentId) ? null : (deps.walledFolderName(documentId) ?? ""),
        hasWall,
      }),
      /** The Note's own words: only a kept-inside Folder withholds any, as when the AI reads the Note. */
      wordsGate: createWallGate({
        documents: liveDocs,
        keptInside: (documentId) => (open(documentId) ? null : deps.walledFolderName(documentId)),
        hasWall,
      }),
    };
  };
  const wallGateFor = (pairingId: string, mindId: string) => gatesFor(pairingId, mindId).gate;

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

  const sentenceGateFor = (
    pairingId: string,
    mindId: string,
    sentences: readonly AskedSentence[],
  ) => {
    const { gate, wordsGate } = gatesFor(pairingId, mindId);
    const language = deps.language?.() ?? "en";
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    return deps.peekMind(mindId, (fragment) => {
      const marked = checkedSentences(fragment);
      const byId = new Map(marked.map((each) => [each.check.id, each]));
      const byWords = new Map<string, typeof marked>();
      for (const each of marked) {
        for (const words of new Set([each.sentence, each.said, each.check.text])) {
          const key = requestWords(words);
          const matches = byWords.get(key) ?? [];
          matches.push(each);
          byWords.set(key, matches);
        }
      }
      let all:
        | (ReturnType<typeof requestSentences>[number] | ReturnType<typeof everySentence>[number])[]
        | undefined;
      return sentences.map((asked): AskedSentence => {
        let found = asked.checkId ? byId.get(asked.checkId) : undefined;
        let current:
          | (typeof marked)[number]
          | ReturnType<typeof requestSentences>[number]
          | ReturnType<typeof everySentence>[number]
          | undefined = found;
        if (!found) {
          if (!all) all = [...requestSentences(fragment), ...everySentence(fragment)];
          const markedMatches = byWords.get(requestWords(asked.sentence)) ?? [];
          const matches = all.filter(
            (each) => requestWords(each.text) === requestWords(asked.sentence),
          );
          const withheldIn = (each: NonNullable<typeof current>) => {
            const span = "sentences" in each ? each.sentences : each;
            return (
              ("check" in each && gatedFileRow(each, wordsGate, t)?.withheld === true) ||
              enclosingWalledAnalysisTable(each.element, wordsGate) ||
              walledDetailOfSpan(each.element, span.from, span.to, wordsGate) !== null ||
              each.citations.some((cite) => !canShowPassage(cite, wordsGate))
            );
          };
          found = markedMatches.find(withheldIn);
          current = found ?? matches.find(withheldIn) ?? markedMatches[0] ?? matches[0];
          if (!found && current && "check" in current) found = current;
        }
        if (!current) {
          const { quote: _quote, ...rest } = asked;
          return wordsGate.hasWall ? { ...rest, sentence: withheldDocumentLabel(t) } : rest;
        }
        const rendered =
          (found && gatedFileRow(found, wordsGate, t)) ??
          gatedSentenceText(
            current,
            wordsGate,
            t,
            "documentChipWords" in current && current.documentChipWords,
          );
        const same =
          requestWords(rendered.text) === requestWords(asked.sentence) ||
          (found && requestWords(found.sentence) === requestWords(asked.sentence));
        const sentence = rendered.withheld
          ? rendered.text || withheldDocumentLabel(t)
          : same
            ? asked.sentence
            : comparableSentence(rendered.text);
        if (!rendered.withheld && (!asked.quote || quoteAllowed(fragment, gate, asked, found)))
          return { ...asked, sentence };
        const { quote: _quote, ...rest } = asked;
        return { ...rest, sentence };
      });
    });
  };

  const quoteAllowed = (
    fragment: Y.XmlFragment,
    gate: WallGate,
    sentence: AskedSentence,
    marked: ReturnType<typeof checkedSentences>[number] | undefined,
  ): boolean => {
    if (!marked || !sentence.checkId || marked.check.id !== sentence.checkId) return false;
    const markWall = evaluateSentenceMarkWall(fragment.doc, marked.check, gate);
    if (quoteWithheld(markWall, gate)) return false;
    if (!marked.citations.every((cite) => canShowPassage(cite, gate))) return false;
    if (gate.seesAllDocuments) return true;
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
      (candidate) => candidate === wanted || (wanted.length >= 200 && candidate.startsWith(wanted)),
    );
  };

  const allowFixQuote = (pairingId: string, mindId: string, sentence: AskedSentence): boolean => {
    const gate = wallGateFor(pairingId, mindId);
    return deps.peekMind(mindId, (fragment) =>
      quoteAllowed(
        fragment,
        gate,
        sentence,
        checkedSentences(fragment).find((each) => each.check.id === sentence.checkId),
      ),
    );
  };

  return { allowDocumentQuote, allowFixQuote, fixQuoteVerifiable, sentenceGateFor };
}
