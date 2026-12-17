/**
 * The evaluation's Citations, recorded from a run and written by hand
 * (tests/fixtures/eval-citations-2026-10-07.json, eval-format-citations.json), found a window at a
 * time where the whole search finds them (#4392). Each quote is looked for in its Document's text
 * as the Check joins it, placed in a longer text so that a window's cut falls on the quote's first
 * letters and on its middle, and again with its first place refused, as a quote that must stand
 * once, and looked for near its place, as a long Unit's Citation looks for it (#4595).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { FORMATS_SET, loadEvaluationSet } from "../../eval/lib/evaluationSet";
import { joinedTextOf } from "../../src/core/agents/reportFileQuoteMatch";
import { kindOf } from "../../src/core/documents/files";
import type { PageText } from "../../src/core/documents/passages";
import { processFile } from "../../src/core/documents/processing";
import { cleanQuote } from "../../src/shared/quotedSpans";
import { findQuote, lostLigatures, type MatchOptions } from "../../src/shared/quoteMatch";
import { findQuoteInWindows, QUOTE_WINDOW, runSteps } from "../../src/shared/quoteWindows";
import { refusing } from "../helpers/quoteTexts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const fixture = <T>(name: string) =>
  (JSON.parse(readFileSync(join(ROOT, "tests/fixtures", name), "utf8")) as { citations: T[] })
    .citations;

const FILLER = "The garden path runs along the river bank past the old mill.\n\n";
const filler = (length: number) =>
  FILLER.repeat(Math.ceil(length / FILLER.length) + 1).slice(-length);

/** Each cited Document's file, by the name its Citations give, with their quotes. */
function citedFiles(): Map<string, { file: string; quotes: string[] }> {
  const cited = new Map<string, { file: string; quotes: string[] }>();
  const add = (name: string, file: string | undefined, quote: string) => {
    if (!file) throw new Error(`No sample Document is called "${name}".`);
    const entry = cited.get(name) ?? { file, quotes: [] };
    entry.quotes.push(quote);
    cited.set(name, entry);
  };
  for (const { documentName, quote } of fixture<{ documentName: string; quote: string }>(
    "eval-citations-2026-10-07.json",
  )) {
    const file = [
      join(ROOT, "eval", "data", `${documentName}.pdf`),
      join(ROOT, "eval/retrieval/fixtures", `${documentName}.pdf`),
    ].find((path) => existsSync(path));
    add(documentName, file, quote);
  }
  const documents = loadEvaluationSet(ROOT, FORMATS_SET).documents;
  for (const { document, quote } of fixture<{ document: string; quote: string }>(
    "eval-format-citations.json",
  )) {
    add(document, documents.find((each) => each.key === document)?.path, quote);
  }
  return cited;
}

async function storedUnits(name: string, file: string): Promise<PageText[]> {
  const kind = kindOf(file);
  if (!kind) throw new Error(`"${name}" is no kind of file processing reads.`);
  const result = await processFile({ task: "process", documentId: name, kind, file });
  if (result.outcome !== "ready") throw new Error(`"${name}" couldn't be processed.`);
  return result.pages;
}

describe("The evaluation's quotes, a window at a time", { timeout: 240_000 }, () => {
  test("are found where the whole search finds them, with a window's cut inside each", async () => {
    const differ: string[] = [];
    let searched = 0;
    const compare = (
      name: string,
      text: string,
      quote: string,
      options: MatchOptions,
      near?: { start: number; end: number },
      whole = findQuote(text, quote, options),
    ) => {
      searched += 1;
      const windowed = runSteps(findQuoteInWindows(text, quote, options, near));
      if (JSON.stringify(windowed) !== JSON.stringify(whole)) {
        differ.push(JSON.stringify({ name, quote: quote.slice(0, 80), options, whole, windowed }));
      }
      return whole;
    };
    for (const [name, { file, quotes }] of citedFiles()) {
      const joined = joinedTextOf(await storedUnits(name, file), () => []);
      const document = joined.joinedText;
      const options = { numbers: joined.numbers, lostLigatures: lostLigatures(document) };
      for (const quote of new Set(quotes.flatMap((each) => [each, cleanQuote(each)]))) {
        const alone = findQuote(document, quote, options)?.[0];
        const start = alone?.start ?? document.length >> 1;
        const end = alone?.end ?? start + quote.length;
        for (const cut of [start + 1, (start + end) >> 1]) {
          const before = (QUOTE_WINDOW - (cut % QUOTE_WINDOW)) % QUOTE_WINDOW || QUOTE_WINDOW;
          const text = filler(before) + document + filler(2 * QUOTE_WINDOW);
          const found = compare(name, text, quote, options);
          compare(name, text, quote, { ...options, unique: true });
          const first = found?.[0];
          const last = found?.at(-1);
          if (first && last) {
            compare(name, text, quote, { ...options, acceptMatch: refusing([first.start]) });
            const near = { start: first.start - 50, end: last.end + 50 };
            compare(name, text, quote, options, near, found);
          }
        }
      }
    }
    for (const line of differ) console.log(`[quote-windows-fixtures-differ] ${line}`);
    console.log(`[quote-windows-fixtures] ${JSON.stringify({ searched, differ: differ.length })}`);
    expect(searched).toBeGreaterThan(600);
    expect(differ).toEqual([]);
  });
});
