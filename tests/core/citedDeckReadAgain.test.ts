/** What a deck a Citation quotes reads as, once an update reads more of its slides (#5099). */
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE, type Document } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { checkedResult, citationOf } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { para, pptxOf, sp, txBody } from "../helpers/pptx";

const LINES = {
  en: ["The quay was widened by 14 metres.", "The log holds 2^22 readings.", "It closed in 2024."],
  zh: ["码头拓宽了 14 米。", "日志保存了 2^22 条读数。", "码头在 2024 年关闭。"],
};

// protects=an update reads the lines a cited slide gained, so a check can ask about them, and the Citation still finds its words; a quote the new line would split keeps the slide it was taken from; fails_when=the slide stays without its new line although the quote stands, or a Citation loses its words
test.each(["en", "zh"] as const)("a cited slide that only gains a line, %s", async (language) => {
  const [first = "", added = "", last = ""] = LINES[language];
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const lines = [first, added, last].map((line) => para(line)).join("");
  const deck = pptxOf({ slides: [{ shapes: sp({ id: 2, body: txBody(lines) }) }] });
  const before = `${first}\n${last}`;
  const core = startCore(dataDir);
  const documents = await addAndProcess(core, [
    await writeSourceFile(sources, "One line.pptx", deck),
    await writeSourceFile(sources, "Both lines.pptx", Buffer.concat([deck, Buffer.from([0])])),
  ]);
  const [oneLine, bothLines] = documents as [Document, Document];
  const read = (await core.readDocumentText(oneLine.id)).pages[0]?.text;
  expect(read).toBe([first, added, last].join("\n"));
  await core.close();

  const change = (sql: string, ...values: string[]) => {
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run(sql, values);
    db.close();
  };
  change("UPDATE document_pages SET text = ?", before);
  change("UPDATE passages SET text = ?", before);

  const earlier = startCore(dataDir);
  const mind = await earlier.createMind({ title: "Quay" });
  const client = await connectToMind(earlier, mind.id);
  const cited = [
    [oneLine, last],
    [bothLines, before],
  ] as const;
  const content = [];
  for (const [document, quote] of cited) content.push(await citationOf(earlier, document, quote));
  writeMind(client, [{ type: "paragraph", content }]);
  await client.settled();
  await earlier.close();
  change("UPDATE documents SET processing_version = 42");

  const updated = startCore(dataDir);
  await waitForProcessing(
    updated,
    documents.map(({ id }) => id),
  );
  const texts = [];
  for (const [document, quote] of cited) {
    texts.push((await updated.readDocumentText(document.id)).pages[0]?.text);
    const recheck = await updated.recheckCitation({
      documentId: document.id,
      quote,
      pageFrom: 1,
      pageTo: 1,
      mindId: null,
    });
    expect(checkedResult(recheck).check).toBe("found");
  }
  expect(texts).toEqual([read, before]);
  await updated.close();
});
