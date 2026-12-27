import * as Y from "yjs";
import { translate } from "../../shared/i18n";
import { type InlineTextPiece, projectInlineText } from "../../shared/inlineText";
import { isLibraryDocumentId } from "../../shared/libraryFacts";
import type { SourceDocument } from "../../shared/sources";
import { inlinePieces } from "../answers/checks/inlinePieces";
import { checkedSentences, everySentence } from "../answers/checks/sentences";
import { type AskedSentence, CHART_NODE, CITATION_NODE } from "../api";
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
import { keptInsideLabel, withheldDocumentLabel } from "../checkRecord/withheldLabel";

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
  const wallGateFor = (pairingId: string, mindId: string) => {
    const liveDocs = deps.liveDocuments();
    const readableIds = deps.readableDocumentIds(
      pairingId,
      mindId,
      liveDocs.map((each) => each.id),
    );
    const readable = new Set(readableIds);
    return createWallGate({
      documents: liveDocs,
      reach: readable,
      keptInside: (documentId) =>
        readable.has(documentId) || deps.mayRecheckIn(mindId, documentId)
          ? null
          : (deps.walledFolderName(documentId) ?? ""),
      hasWall: deps.hasUnreadableWall?.(pairingId, mindId) ?? deps.hasWallOutside(mindId),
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

  const sentenceGateFor = (
    pairingId: string,
    mindId: string,
    sentences: readonly AskedSentence[],
  ) => {
    const gate = wallGateFor(pairingId, mindId);
    const language = deps.language?.() ?? "en";
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    return deps.peekMind(mindId, (fragment) => {
      const marked = checkedSentences(fragment);
      const byId = new Map(marked.map((each) => [each.check.id, each]));
      const byWords = new Map<string, typeof marked>();
      for (const each of marked) {
        for (const words of new Set([each.sentence, each.said, each.check.text])) {
          const matches = byWords.get(words) ?? [];
          matches.push(each);
          byWords.set(words, matches);
        }
      }
      let all: ReturnType<typeof everySentence> | undefined;
      return sentences.map((asked): AskedSentence => {
        let found = asked.checkId ? byId.get(asked.checkId) : undefined;
        let current:
          | (typeof marked)[number]
          | ReturnType<typeof everySentence>[number]
          | undefined = found;
        if (!found) {
          if (!all) all = everySentence(fragment);
          const markedMatches = byWords.get(asked.sentence) ?? [];
          const matches = all.filter((each) => each.text === asked.sentence);
          const withheldIn = (each: NonNullable<typeof current>) => {
            const span = "sentences" in each ? each.sentences : each;
            return (
              enclosingWalledAnalysisTable(each.element, gate) ||
              walledDetailOfSpan(each.element, span.from, span.to, gate) !== null ||
              each.citations.some((cite) => !canShowPassage(cite, gate))
            );
          };
          found = markedMatches.find(withheldIn);
          current = found ?? matches.find(withheldIn) ?? markedMatches[0] ?? matches[0];
          if (!found && current && "check" in current) found = current;
        }
        if (!current) {
          if (gate.seesAllDocuments) return asked;
          const { quote: _quote, ...rest } = asked;
          return { ...rest, sentence: withheldDocumentLabel(t) };
        }
        const span = "sentences" in current ? current.sentences : current;
        const { element } = current;
        if (enclosingWalledAnalysisTable(element, gate)) {
          const { quote: _quote, ...rest } = asked;
          return { ...rest, sentence: withheldDocumentLabel(t) };
        }
        if (element.nodeName === CHART_NODE) {
          const detail = walledDetailOfSpan(element, span.from, span.to, gate);
          if (detail !== null) {
            const { quote: _quote, ...rest } = asked;
            return { ...rest, sentence: keptInsideLabel(detail, t) };
          }
        }
        const nodes = new Map<number, Y.XmlElement>();
        let at = 0;
        for (const child of element.toArray()) {
          if (child instanceof Y.XmlText) at += child.length;
          else if (child instanceof Y.XmlElement) {
            nodes.set(at, child);
            at += 1;
          }
        }
        let withheld = false;
        let withheldCitation = false;
        const parts = inlinePieces(element).flatMap((piece): InlineTextPiece[] => {
          if (piece.from >= span.to || piece.to <= span.from || piece.kind === "removed") return [];
          const node = nodes.get(piece.from);
          if (node) {
            const detail =
              node.nodeName === CITATION_NODE
                ? gate.checkCitation(node.getAttributes()).walledFolder
                : walledDetailOfSpan(element, piece.from, piece.to, gate);
            const outside =
              node.nodeName === CITATION_NODE && !canShowPassage(node.getAttributes(), gate);
            if (detail !== null || outside) {
              withheld = true;
              if (node.nodeName === CITATION_NODE) withheldCitation = true;
              return [
                {
                  kind: "text",
                  text: keptInsideLabel(detail ?? "", t),
                  from: piece.from,
                  to: piece.to,
                },
              ];
            }
          }
          if (piece.kind === "text") {
            const start = Math.max(0, span.from - piece.from);
            const end = Math.min(piece.text.length, span.to - piece.from);
            return [
              {
                ...piece,
                text: piece.text.slice(start, end),
                ...(piece.said && { said: piece.said.slice(start, end) }),
              },
            ];
          }
          return [piece];
        });
        if (!withheldCitation) {
          const citation = current.citations.find((each) => !canShowPassage(each, gate));
          if (citation) {
            withheld = true;
            parts.push({
              kind: "text",
              text: keptInsideLabel(gate.checkCitation(citation).walledFolder ?? "", t),
              from: span.to,
              to: span.to + 1,
            });
          }
        }
        const rendered = projectInlineText(parts).said.trim();
        if (
          !withheld &&
          found &&
          found.sentence !== asked.sentence &&
          rendered !== asked.sentence &&
          !gate.seesAllDocuments
        ) {
          const { quote: _quote, ...rest } = asked;
          return { ...rest, sentence: withheldDocumentLabel(t) };
        }
        if (!withheld && (!asked.quote || quoteAllowed(fragment, gate, asked, found))) return asked;
        const { quote: _quote, ...rest } = asked;
        return withheld ? { ...rest, sentence: rendered || withheldDocumentLabel(t) } : rest;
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
