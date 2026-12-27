import { quotedName } from "../../shared/naming";
import type { AskedSentence } from "../api";
import type { Say } from "./askWhere";
import type { RequestFixQuote, RequestNamed } from "./requests";

const quoteOf = (asked: AskedSentence, say: Say) =>
  asked.quote ? say("agents.ask.request.quote", { quote: quotedName(asked.quote) }) : "";

/** Renders a fix request while recording each embedded quote's exact span in `request` (#4059). */
export function renderFixWithQuotes(
  askedSentences: readonly AskedSentence[],
  say: Say,
  build: (
    quoteSlot: (each: AskedSentence, index: number) => string,
    sentenceSlot: (index: number) => string,
  ) => string,
): { request: string; named?: RequestNamed } {
  let tag = "\uE000FQ";
  while (
    askedSentences.some(
      (each) => each.sentence.includes(tag) || (each.quote?.includes(tag) ?? false),
    )
  ) {
    tag += "X";
  }
  const slot = (kind: string, index: number) => `${tag}:${kind}:${index}\uE001`;
  const rendered = build(
    (each, index) => (each.quote ? slot("q", index) : ""),
    (index) =>
      /[“”]/.test(askedSentences[index]?.sentence ?? "")
        ? `‘${slot("s", index)}’`
        : `“${slot("s", index)}”`,
  );
  const slots = askedSentences
    .flatMap((sentence, index) => [
      { token: slot("s", index), kind: "sentence" as const, sentence, text: sentence.sentence },
      ...(sentence.quote
        ? [
            {
              token: slot("q", index),
              kind: "quote" as const,
              sentence,
              text: quoteOf(sentence, say),
            },
          ]
        : []),
    ])
    .map((entry) => ({ ...entry, at: rendered.indexOf(entry.token) }))
    .filter((entry) => entry.at >= 0)
    .sort((a, b) => a.at - b.at);
  let request = "";
  let cursor = 0;
  const fixQuotes: RequestFixQuote[] = [];
  for (const entry of slots) {
    request += rendered.slice(cursor, entry.at);
    const start = request.length;
    request += entry.text;
    if (entry.text)
      fixQuotes.push({ start, end: request.length, kind: entry.kind, sentence: entry.sentence });
    cursor = entry.at + entry.token.length;
  }
  request += rendered.slice(cursor);
  return {
    request,
    ...(fixQuotes.length > 0 && {
      named: { open: [], folders: [], documents: [], fixQuotes },
    }),
  };
}
