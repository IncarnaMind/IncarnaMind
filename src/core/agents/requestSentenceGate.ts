import type { AskedSentence } from "../api";
import type { KeptRequest, RequestFixQuote } from "./requests";

export type GateSentences = (sentences: readonly AskedSentence[]) => AskedSentence[];

type Replaced = { entry: RequestFixQuote; replacement: string };

function replacements(
  req: KeptRequest,
  raw: string,
  gate: GateSentences,
): { items: Replaced[]; missing: boolean } {
  const entries = [...(req.named?.fixQuotes ?? [])];
  const missing: AskedSentence[] = [];
  if (!entries.some((entry) => entry.kind === "sentence") && req.sentences.length > 0) {
    const asked: AskedSentence[] = req.sentences.map((each) => ({
      sentence: each.sentence,
      verdict: "not-found",
      ...(each.checkId ? { checkId: each.checkId } : {}),
    }));
    let from = 0;
    for (let i = 0; i < asked.length; i++) {
      const sentence = asked[i];
      if (!sentence) continue;
      const at = raw.indexOf(sentence.sentence, from);
      if (at < 0) {
        missing.push(sentence);
        continue;
      }
      entries.push({ start: at, end: at + sentence.sentence.length, kind: "sentence", sentence });
      from = at + sentence.sentence.length;
    }
  }
  entries.sort((a, b) => a.start - b.start);
  if (entries.length === 0 && missing.length === 0) return { items: [], missing: false };
  const safe = gate([...entries.map((entry) => entry.sentence), ...missing]);
  return {
    missing: missing.some(
      (sentence, index) => safe[entries.length + index]?.sentence !== sentence.sentence,
    ),
    items: entries.map((entry, index) => ({
      entry,
      replacement:
        entry.kind === "sentence"
          ? (safe[index]?.sentence ?? "")
          : safe[index]?.quote
            ? raw.slice(entry.start, entry.end)
            : "",
    })),
  };
}

export function redactFixText(
  req: KeptRequest,
  raw: string,
  gate: GateSentences,
): { text: string; remaining: RequestFixQuote[] } {
  const { items, missing } = replacements(req, raw, gate);
  if (missing) return { text: "", remaining: [] };
  let text = "";
  let cursor = 0;
  const remaining: RequestFixQuote[] = [];
  for (const { entry, replacement } of items) {
    const start = Math.max(cursor, Math.min(raw.length, entry.start));
    const end = Math.max(start, Math.min(raw.length, entry.end));
    if (end <= start) continue;
    text += raw.slice(cursor, start);
    const nextStart = text.length;
    text += replacement;
    if (replacement) remaining.push({ ...entry, start: nextStart, end: text.length });
    cursor = end;
  }
  return { text: text + raw.slice(cursor), remaining };
}

export function createFixSliceGate(req: KeptRequest, raw: string, gate: GateSentences) {
  const { items, missing } = replacements(req, raw, gate);
  return (from: number, to: number): string => {
    if (missing) return "";
    let text = "";
    let cursor = from;
    for (const { entry, replacement } of items) {
      if (entry.end <= from || entry.start >= to) continue;
      const start = Math.max(cursor, entry.start);
      const end = Math.min(to, entry.end);
      if (start > cursor) text += raw.slice(cursor, start);
      if (replacement === raw.slice(entry.start, entry.end)) text += raw.slice(start, end);
      else if (entry.start >= from && entry.start < to) text += replacement;
      cursor = Math.max(cursor, end);
    }
    return text + raw.slice(cursor, to);
  };
}
