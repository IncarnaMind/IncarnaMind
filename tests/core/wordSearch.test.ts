import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { textSearch } from "../../src/core/documents/textSearch";
import { openDatabase } from "../../src/core/storage";
import { excerptOf, findTerms, searchTerms } from "../../src/core/wordSearch";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const marked = (text: string, ranges: readonly { start: number; end: number }[]) =>
  ranges.map((range) => text.slice(range.start, range.end));

describe("finding the words of a search in text", () => {
  const long = `The harbour pilot boarded at dawn. ${"Tides were logged. ".repeat(500)}The harbour pilot left.`;

  test("finds every place in the whole text, unless told to stop soon after the first", () => {
    const terms = searchTerms("harbour pilot");
    expect(marked(long, findTerms(long, terms))).toEqual(["harbour", "pilot", "harbour", "pilot"]);
    expect(marked(long, findTerms(long, terms, 160))).toEqual(["harbour", "pilot"]);
  });

  test("a term of several words that starts before one found first still counts", () => {
    // As "聯合國大會" folds to two words: a term can be a run of them.
    const text = "The night shift harbour pilot boarded";
    expect(marked(text, findTerms(text, [["night", "shift", "harbour"], ["shift"]], 20))).toEqual([
      "night shift harbour",
    ]);
  });

  test("an excerpt of a long Passage marks the words in it, with the rest cut", () => {
    const { excerpt, highlights } = excerptOf(long, searchTerms("pilot"));
    expect(excerpt.startsWith("The harbour pilot boarded at dawn.")).toBe(true);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(marked(excerpt, highlights)).toEqual(["pilot"]);
  });

  test("maps normalised matches back to raw spans across line-end hyphens and spaced CJK", () => {
    const hyphen = "An inter-\nnational treaty and self-\nreported data.";
    expect(marked(hyphen, findTerms(hyphen, searchTerms("international")))).toEqual([
      "inter-\nnational",
    ]);
    expect(marked(hyphen, findTerms(hyphen, searchTerms("self-reported")))).toEqual([
      "self-\nreported",
    ]);
    expect(marked(hyphen, findTerms(hyphen, searchTerms("selfreported")))).toEqual([
      "self-\nreported",
    ]);

    const cjk = "报告显示 财 务 报 表 已发布。";
    expect(marked(cjk, findTerms(cjk, searchTerms("财务报表")))).toEqual(["财 务 报 表"]);
    expect(marked(cjk, findTerms(cjk, searchTerms("財務報表")))).toEqual(["财 务 报 表"]);
  });

  test("searchDocumentText keeps hyphenated line breaks, spaced CJK, and falls back to passage start when unmarkable", async () => {
    const dataFolder = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataFolder);
    try {
      const [hyphenDoc, cjkDoc, phraseDoc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Hyphen.txt",
          "An inter-\nnational self-\nreported éco-\nfriendly survey.\n",
        ),
        await writeSourceFile(sources, "CjkSpaces.txt", "报告显示 财 务 报 表 已发布。\n"),
        await writeSourceFile(sources, "Notable.txt", "A notable discovery was recorded.\n"),
      ]);
      if (!hyphenDoc || !cjkDoc || !phraseDoc) throw new Error("Documents were not added.");

      for (const query of ["international", "self-reported", "selfreported", "éco-friendly"]) {
        const hits = await core.searchDocumentText(query);
        expect(
          hits.map((h) => h.documentId),
          query,
        ).toEqual([hyphenDoc.id]);
        expect(hits[0]?.highlights.length, query).toBeGreaterThan(0);
      }
      // An ordinary two-word phrase without a hyphen never collapses into one word ("no table" != "notable").
      expect(await core.searchDocumentText("no table")).toEqual([]);

      const cjkHits = await core.searchDocumentText("财务报表");
      expect(cjkHits.map((h) => h.documentId)).toEqual([cjkDoc.id]);
      const firstHit = cjkHits[0];
      const firstHighlight = firstHit?.highlights[0];
      expect(firstHighlight).toBeDefined();
      expect(firstHit?.excerpt.slice(firstHighlight?.start, firstHighlight?.end)).toBe(
        "财 务 报 表",
      );

      // Even when the index holds a token that excerptOf cannot mark in raw text, the Document is still returned.
      const db = openDatabase(join(dataFolder, DATABASE_FILE));
      try {
        const seq = db.get<{ seq: number }>(
          "SELECT seq FROM passages WHERE document_id = ? LIMIT 1",
          [hyphenDoc.id],
        )?.seq;
        if (seq === undefined) throw new Error("Missing passage seq.");
        db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(seq)]);
        db.run("INSERT INTO passages_fts(rowid, text) VALUES (?, ?)", [
          BigInt(seq),
          "phantomtoken",
        ]);
        const fallback = textSearch(db, "phantomtoken", 10);
        expect(fallback.map((h) => h.documentId)).toEqual([hyphenDoc.id]);
        expect(fallback[0]?.highlights).toEqual([]);
        expect(fallback[0]?.excerpt).toContain("An inter-");
      } finally {
        db.close();
      }
    } finally {
      await core.close();
    }
  });
});
