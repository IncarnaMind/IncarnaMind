import type {
  AskedSentence,
  NoteComposedRequest,
  NoteFixRequest,
  NoteQuoteCheck,
} from "../core/api";
import type { Language } from "../core/language";
import { translate } from "./i18n";
import { quotedName } from "./naming";

/** What a fix asks, in the words the User would type: the sentence, what the check found, the quote. */
export function fixRequestWords(sentences: readonly AskedSentence[], language: Language): string {
  const say = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  const parts = (each: AskedSentence) => ({
    sentence: quotedName(each.sentence),
    verdict: say(`agents.ask.verdict.${each.verdict}`),
    quote: each.quote ? say("agents.ask.inNote.quote", { quote: quotedName(each.quote) }) : "",
  });
  const [only] = sentences;
  if (only && sentences.length === 1) return say("agents.ask.inNote.fix", parts(only));
  return say("agents.ask.inNote.fixAll", {
    count: sentences.length,
    sentences: sentences
      .map((each, at) => say("agents.ask.request.fixAll.item", { n: at + 1, ...parts(each) }))
      .join("\n"),
  });
}

/** What Search the web asks of the User's own AI, sent whole (#822). */
export function webSearchRequestWords(sentence: string, language: Language): string {
  return translate(language, "claim.webQuestion", { sentence });
}

/** What Update the sentence asks of the User's own AI when a cited Document changed (#4285, #822). */
export function updateCitationRequestWords(
  {
    sentence,
    documentName,
    newQuote,
  }: { sentence: string; documentName: string; newQuote: string | null },
  language: Language,
): string {
  const quote = newQuote?.trim() ?? "";
  return quote !== ""
    ? translate(language, "agents.ask.inNote.updateCitation", {
        document: quotedName(documentName),
        sentence: quotedName(sentence),
        quote: quotedName(quote),
      })
    : translate(language, "agents.ask.inNote.updateCitation.noQuote", {
        document: quotedName(documentName),
        sentence: quotedName(sentence),
      });
}

/** Quote-gating record preserved when a held Fix or update-citation request is edited in place (#822). */
export function quoteCheckAfterEdit(prior: {
  fix?: NoteFixRequest;
  composed?: NoteComposedRequest;
  quoteCheck?: NoteQuoteCheck;
}): NoteQuoteCheck | undefined {
  if (prior.quoteCheck) return prior.quoteCheck;
  if (prior.fix) {
    if (prior.fix.sentences.length > 0) return { kind: "fix", sentences: prior.fix.sentences };
  }
  if (prior.composed?.kind === "web-search") {
    return {
      kind: "fix",
      sentences: [{ sentence: prior.composed.sentence, verdict: "not-found" }],
    };
  }
  if (prior.composed?.kind === "update-citation") {
    return prior.composed.documentId
      ? {
          kind: "document",
          documentId: prior.composed.documentId,
          sentences: [{ sentence: prior.composed.sentence, verdict: "not-found" }],
        }
      : { kind: "unverifiable" };
  }
  return undefined;
}
