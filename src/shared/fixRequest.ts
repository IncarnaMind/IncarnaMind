import type { AskedSentence } from "../core/api";
import type { Language } from "../core/language";
import { translate } from "./i18n";
import { quotedName } from "./naming";
import { MAX_NOTE_ASK_CHARS } from "./noteAsk";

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

const sliceWholeChars = (text: string, maxUnits: number): string => {
  if (maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text;
  let end = maxUnits;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
};

const clipTo = (text: string, max: number): string =>
  max <= 1 || text.length <= max
    ? sliceWholeChars(text, max)
    : `${sliceWholeChars(text, max - 1)}…`;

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
  const render = (s: string, q: string) =>
    q !== ""
      ? translate(language, "agents.ask.inNote.updateCitation", {
          document: quotedName(documentName),
          sentence: quotedName(s),
          quote: quotedName(q),
        })
      : translate(language, "agents.ask.inNote.updateCitation.noQuote", {
          document: quotedName(documentName),
          sentence: quotedName(s),
        });
  const full = render(sentence, quote);
  if (full.length <= MAX_NOTE_ASK_CHARS) return full;
  if (quote === "") {
    const overhead = render("x", "").length - 1;
    const budget = Math.max(40, MAX_NOTE_ASK_CHARS - overhead);
    return render(clipTo(sentence, budget), "");
  }
  const overhead = render("x", "x").length - 2;
  const budget = Math.max(40, MAX_NOTE_ASK_CHARS - overhead);
  const half = Math.floor(budget / 2);
  const sentenceMax = Math.max(half, budget - Math.min(quote.length, half));
  const quoteMax = Math.max(20, budget - Math.min(sentence.length, sentenceMax));
  return render(clipTo(sentence, sentenceMax), clipTo(quote, quoteMax));
}
