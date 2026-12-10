import type { AskedSentence } from "../core/api";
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

/** What Update the sentence asks of the User's own AI when a cited Document changed (#4285). */
export function updateCitationRequestWords(
  {
    sentence,
    documentName,
    newQuote,
  }: { sentence: string; documentName: string; newQuote: string | null },
  language: Language,
): string {
  const quote = newQuote?.trim() ?? "";
  if (quote !== "") {
    return translate(language, "agents.ask.inNote.updateCitation", {
      document: quotedName(documentName),
      sentence: quotedName(sentence),
      quote: quotedName(quote),
    });
  }
  return translate(language, "agents.ask.inNote.updateCitation.noQuote", {
    document: quotedName(documentName),
    sentence: quotedName(sentence),
  });
}
