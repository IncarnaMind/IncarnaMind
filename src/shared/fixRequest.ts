import type { AskedSentence } from "../core/api";
import type { Language } from "../core/language";
import { translate } from "./i18n";
import { quotedName } from "./naming";
import { MAX_NOTE_ASK_CHARS } from "./noteAsk";

const MIN_FIX_SENTENCE = 32;
const MIN_FIX_QUOTE = 20;

const sliceWholeChars = (text: string, maxUnits: number): string => {
  if (maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text;
  let end = maxUnits;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
};

/** Clips `text` to at most `max` UTF-16 code units without splitting surrogate pairs, ending with "…" when cut. */
export const clipText = (text: string, max: number): string =>
  max <= 1 || text.length <= max
    ? sliceWholeChars(text, max)
    : `${sliceWholeChars(text, max - 1)}…`;

/** Distributes `budget` across items so shorter items stay whole and longer ones share the remainder equally. */
function fitLengths(lengths: readonly number[], budget: number): number[] {
  const total = lengths.reduce((sum, each) => sum + each, 0);
  if (total <= budget) return [...lengths];
  const order = lengths
    .map((length, index) => ({ length, index }))
    .sort((a, b) => a.length - b.length);
  const result = new Array<number>(lengths.length).fill(0);
  let remaining = Math.max(0, budget);
  let left = order.length;
  for (const { length, index } of order) {
    const share = Math.floor(remaining / left);
    const take = Math.min(length, share);
    result[index] = take;
    remaining -= take;
    left -= 1;
  }
  return result;
}

/** What a fix asks, in the words the User would type: the sentence, what the check found, the quote. */
export function fixRequestWords(
  sentences: readonly AskedSentence[],
  language: Language,
  maxChars = MAX_NOTE_ASK_CHARS,
): string {
  const say = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  const quotePart = (quote: string | undefined) =>
    quote ? say("agents.ask.inNote.quote", { quote: quotedName(quote) }) : "";
  const parts = (each: AskedSentence, sentenceText = each.sentence, quoteText = each.quote) => ({
    sentence: quotedName(sentenceText),
    verdict: say(`agents.ask.verdict.${each.verdict}`),
    quote: quotePart(quoteText),
  });
  const [only] = sentences;
  if (only && sentences.length === 1) {
    const quote = only.quote?.trim() ?? "";
    const render = (sentenceText: string, quoteText: string) =>
      say("agents.ask.inNote.fix", parts(only, sentenceText, quoteText || undefined));
    const full = render(only.sentence, quote);
    if (full.length <= maxChars) return full;
    if (quote !== "") {
      const overhead = render("x", "x").length - 2;
      const budget = maxChars - overhead;
      if (budget >= 40) {
        const half = Math.floor(budget / 2);
        const sentenceMax = Math.max(half, budget - Math.min(quote.length, half));
        const quoteMax = budget - Math.min(only.sentence.length, sentenceMax);
        if (quoteMax >= MIN_FIX_QUOTE) {
          return clipText(
            render(clipText(only.sentence, sentenceMax), clipText(quote, quoteMax)),
            maxChars,
          );
        }
      }
    }
    const overhead = render("x", "").length - 1;
    const budget = Math.max(1, maxChars - overhead);
    return clipText(render(clipText(only.sentence, budget), ""), maxChars);
  }

  const renderItem = (
    each: AskedSentence,
    at: number,
    sentenceText: string,
    quoteText: string | undefined,
  ) =>
    say("agents.ask.request.fixAll.item", { n: at + 1, ...parts(each, sentenceText, quoteText) });
  const renderList = (
    items: readonly { each: AskedSentence; sentence: string; quote: string | undefined }[],
    omitted = 0,
  ) => {
    const lines = items.map((item, at) => renderItem(item.each, at, item.sentence, item.quote));
    if (omitted > 0) lines.push(say("agents.ask.inNote.fixAll.more", { count: omitted }));
    return say("agents.ask.inNote.fixAll", {
      count: sentences.length,
      sentences: lines.join("\n"),
    });
  };

  const full = renderList(
    sentences.map((each) => ({ each, sentence: each.sentence, quote: each.quote })),
  );
  if (full.length <= maxChars) return full;

  const emptyList = renderList(sentences.map((each) => ({ each, sentence: "", quote: undefined })));
  const allBudget = maxChars - emptyList.length;
  const sentenceLengths = sentences.map((each) => each.sentence.length);
  const sentenceSum = sentenceLengths.reduce((sum, each) => sum + each, 0);

  if (sentenceSum <= allBudget) {
    const quoteShell = quotePart("x").length - 1;
    const quoted = sentences.flatMap((each, index) => {
      const trimmed = each.quote?.trim() ?? "";
      return trimmed ? [{ index, quote: trimmed }] : [];
    });
    const quoteTextBudget = allBudget - sentenceSum - quoted.length * quoteShell;
    if (quoted.length > 0 && quoteTextBudget >= quoted.length * MIN_FIX_QUOTE) {
      const caps = fitLengths(
        quoted.map((each) => each.quote.length),
        quoteTextBudget,
      );
      const quoteByIndex = new Map<number, string>();
      quoted.forEach((entry, at) => {
        const cap = caps[at] ?? 0;
        if (cap > 0) quoteByIndex.set(entry.index, clipText(entry.quote, cap));
      });
      const withQuotes = renderList(
        sentences.map((each, index) => ({
          each,
          sentence: each.sentence,
          quote: quoteByIndex.get(index),
        })),
      );
      if (withQuotes.length <= maxChars) return withQuotes;
    }
    return clipText(
      renderList(sentences.map((each) => ({ each, sentence: each.sentence, quote: undefined }))),
      maxChars,
    );
  }

  if (allBudget >= sentences.length * MIN_FIX_SENTENCE) {
    const caps = fitLengths(sentenceLengths, allBudget);
    const clippedAll = renderList(
      sentences.map((each, index) => ({
        each,
        sentence: clipText(each.sentence, caps[index] ?? MIN_FIX_SENTENCE),
        quote: undefined,
      })),
    );
    if (clippedAll.length <= maxChars) return clippedAll;
  }

  for (let kept = sentences.length - 1; kept >= 1; kept -= 1) {
    const subset = sentences.slice(0, kept);
    const omitted = sentences.length - kept;
    const shell = renderList(
      subset.map((each) => ({ each, sentence: "", quote: undefined })),
      omitted,
    );
    const budget = maxChars - shell.length;
    if (budget < kept * MIN_FIX_SENTENCE && kept > 1) continue;
    const caps = fitLengths(
      subset.map((each) => each.sentence.length),
      Math.max(kept, budget),
    );
    const candidate = renderList(
      subset.map((each, index) => ({
        each,
        sentence: clipText(each.sentence, caps[index] ?? 1),
        quote: undefined,
      })),
      omitted,
    );
    if (candidate.length <= maxChars) return candidate;
  }
  return clipText(full, maxChars);
}

/** What Search the web asks of the User's own AI, bounded to the Note conversation's limit (#822). */
export function webSearchRequestWords(
  sentence: string,
  language: Language,
  maxChars = MAX_NOTE_ASK_CHARS,
): string {
  const render = (text: string) => translate(language, "claim.webQuestion", { sentence: text });
  const full = render(sentence);
  if (full.length <= maxChars) return full;
  const overhead = render("x").length - 1;
  const budget = Math.max(1, maxChars - overhead);
  return clipText(render(clipText(sentence, budget)), maxChars);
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
  const render = (s: string, q: string, doc = documentName) =>
    q !== ""
      ? translate(language, "agents.ask.inNote.updateCitation", {
          document: quotedName(doc),
          sentence: quotedName(s),
          quote: quotedName(q),
        })
      : translate(language, "agents.ask.inNote.updateCitation.noQuote", {
          document: quotedName(doc),
          sentence: quotedName(s),
        });
  const full = render(sentence, quote);
  if (full.length <= MAX_NOTE_ASK_CHARS) return full;
  const doc = clipText(documentName, Math.max(40, Math.floor(MAX_NOTE_ASK_CHARS / 4)));
  if (quote === "") {
    const overhead = render("x", "", doc).length - 1;
    const budget = Math.max(1, MAX_NOTE_ASK_CHARS - overhead);
    return clipText(render(clipText(sentence, budget), "", doc), MAX_NOTE_ASK_CHARS);
  }
  const overhead = render("x", "x", doc).length - 2;
  const budget = Math.max(40, MAX_NOTE_ASK_CHARS - overhead);
  const half = Math.floor(budget / 2);
  const sentenceMax = Math.max(half, budget - Math.min(quote.length, half));
  const quoteMax = Math.max(20, budget - Math.min(sentence.length, sentenceMax));
  return clipText(
    render(clipText(sentence, sentenceMax), clipText(quote, quoteMax), doc),
    MAX_NOTE_ASK_CHARS,
  );
}
