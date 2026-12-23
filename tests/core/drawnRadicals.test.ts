/**
 * A PDF printed on a Mac in Songti says ⼜ for every 口 (#5023). Its text is read as the page shows
 * it, and what a Library quoted of it before is still found where it was.
 */
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { Annotation } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { placedRange } from "../../src/renderer/src/viewer/annotationMarks";
import { findQuote, findQuoteInPieces, findQuoteOccurrences } from "../../src/shared/quoteMatch";
import { chinesePdf } from "../helpers/chromiumPdf";
import { checkedResult } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";

const IN_FILE = "港⼜出⼜货值⽐上年增加，又创新高。";
const SHOWN = IN_FILE.replaceAll("⼜", "口");
const SONGTI = "AAAAAA+STSongti-SC-Regular";

const pageOf = (dataDir: string) =>
  queryDatabase<{ text: string }>(
    dataDir,
    "SELECT text FROM document_pages WHERE deleted_at IS NULL",
    [],
  ).map((row) => row.text);

test("a Library read before keeps its Citations and highlights of the PDF once it is read again", async () => {
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir);
  const [document] = await addAndProcess(first, [
    await writeSourceFile(await createSourceFolder(), "通报.pdf", chinesePdf(IN_FILE, SONGTI)),
  ]);
  if (!document) throw new Error("The PDF wasn't added.");
  expect(pageOf(dataDir)).toEqual([SHOWN]);
  first.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  for (const table of ["document_pages", "passages"])
    db.run(`UPDATE ${table} SET text = replace(text, '口', '⼜')`);
  db.close();

  const recheck = async (core: typeof first, quote: string) =>
    checkedResult(
      await core.recheckCitation({
        mindId: null,
        documentId: document.id,
        quote,
        pageFrom: 1,
        pageTo: 1,
      }),
    ).check;
  const old = startCore(dataDir);
  const highlight = await old.createAnnotation({
    documentId: document.id,
    parts: [{ unit: 1, text: "出⼜货值⽐上年增加" }],
    colour: "yellow",
  });
  expect(highlight.check).toBe("found");
  expect(await recheck(old, "港又出又货值")).toBe("found");
  expect(await recheck(old, "港口出口货值")).toBe("not-found");
  old.close();
  const update = openDatabase(join(dataDir, DATABASE_FILE));
  update.run("UPDATE documents SET processing_version = 38");
  update.close();

  const core = startCore(dataDir);
  await waitForProcessing(core, [document.id]);
  expect(pageOf(dataDir)).toEqual([SHOWN]);
  for (const quote of [highlight.quote, "港又出又货值", "港口出口货值"])
    expect(await recheck(core, quote)).toBe("found");
  expect(await recheck(core, "口创新高")).toBe("not-found");
  expect(await core.listAnnotations(document.id)).toMatchObject([
    { id: highlight.id, check: "found", missing: false },
  ]);
});

test("a quote from before is marked where it is in the page's text, and 又 stays 又 elsewhere", () => {
  const start = SHOWN.indexOf("出口");
  expect(findQuoteOccurrences(SHOWN, "出⼜货值")).toEqual([{ start, end: start + 4 }]);
  expect(findQuoteInPieces([{ text: SHOWN }], "出又货值")).toEqual([
    { piece: 0, start, end: start + 4 },
  ]);
  expect(findQuoteOccurrences("港口出口货值", "出又货值")).toEqual([]);
  expect(findQuoteOccurrences("港口出口货值", "出⼜货值")).toEqual([{ start: 2, end: 6 }]);
  expect(findQuote("又创新高", "口创新高")).toBeNull();
});

test("a highlight is drawn where the words around it are, and one from before where they were", () => {
  const text = "对外又增，出口又增；⽐上年出又又增，进口又增。";
  const at = (quote: string, before: string, after: string) => {
    const place = placedRange(text, {
      quote,
      anchor: { parts: [{ unit: 1, text: quote, before, after }] } as Annotation["anchor"],
    });
    return place && text.slice(0, place.start);
  };
  expect(at("又增", "出口", "；")).toBe("对外又增，出口");
  expect(at("又增", "出又", "，")).toBe("对外又增，出口又增；⽐上年出又");
  expect(at("又又增", "进", "。")).toBe("对外又增，出口又增；⽐上年出又又增，进");
});
