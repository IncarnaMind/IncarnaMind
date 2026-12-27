import { ASK_VERDICTS } from "../api";
import { isRecord } from "../errors";
import type { RequestFixQuote } from "./requests";

export function fixQuotesOf(value: unknown): RequestFixQuote[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const out: RequestFixQuote[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isRecord(item.sentence)) continue;
    const rawSentence = item.sentence;
    const start = item.start;
    const end = item.end;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start
    ) {
      continue;
    }
    const verdict = ASK_VERDICTS.find((candidate) => candidate === rawSentence.verdict);
    const sentence = typeof rawSentence.sentence === "string" ? rawSentence.sentence.trim() : "";
    if (!verdict || sentence === "") continue;
    const checkId =
      typeof rawSentence.checkId === "string" && rawSentence.checkId !== ""
        ? rawSentence.checkId
        : undefined;
    const quote =
      typeof rawSentence.quote === "string" && rawSentence.quote.trim() !== ""
        ? rawSentence.quote
        : undefined;
    out.push({
      start,
      end,
      ...(item.kind === "sentence" || item.kind === "quote" ? { kind: item.kind } : {}),
      sentence: {
        sentence,
        verdict,
        ...(checkId !== undefined && { checkId }),
        ...(quote !== undefined && { quote }),
      },
    });
  }
  return out.length > 0 ? out : undefined;
}
