/** Which of several Documents a search finds alike comes first: by name, however they were read. */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import { DATABASE_FILE } from "../../src/core";
import { checkKeywordSearch } from "../../src/core/documents/checkSearch";
import { keywordQuery, keywordText } from "../../src/core/documents/keywords";
import { OWN_INDEX_CURRENT_SINCE } from "../../src/core/documents/ownIndexVersion";
import { DOCUMENT_NAME_WEIGHT } from "../../src/core/documents/search";
import { documentDataStamp, passageCatalog } from "../../src/core/documents/searchCatalog";
import { rankedPageCatalog } from "../../src/core/documents/searchRankedCatalog";
import { rankedPageSql } from "../../src/core/documents/searchSql";
import { createVectorIndex } from "../../src/core/documents/vectors";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const MONTHS = Array.from({ length: 12 }, (_, at) => `${at + 1}月 sales`);
const READ = [7, 12, 3, 10, 1, 9, 2, 11, 5, 8, 6, 4];
const sheet = (month: number) => `Harbour revenue of the month: ${1000 + month}.`;

async function libraryRead(order: readonly number[]) {
  const dataDir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const core = startCore(dataDir);
  for (const month of order) {
    const path = await writeSourceFile(folder, `${month}月 sales.txt`, sheet(month));
    await addAndProcess(core, [path]);
  }
  return { core, dataDir };
}

const searched = async (core: Core, mode: "keyword" | "hybrid", limit: number) =>
  (await core.searchPassages("harbour revenue", { mode, limit })).map((each) => each.documentName);

describe("Documents a search finds alike", () => {
  // protects=a User who asks the same thing of the same files gets the same sheet, whatever order they were read in; fails_when=what is ranked alike comes in the order it was read, or 10月 before 2月
  it.each([
    ["one after another", MONTHS.map((_, at) => at + 1)],
    ["in no order", READ],
  ])("come in the order of their names, read %s", async (_, order) => {
    const { core, dataDir } = await libraryRead(order);
    for (const mode of ["keyword", "hybrid"] as const) {
      expect(await searched(core, mode, 12), mode).toEqual(MONTHS);
      expect(await searched(core, mode, 5), mode).toEqual(MONTHS.slice(0, 5));
    }
    const documents = await core.listDocuments();
    const nameOf = (id: string | undefined) => documents.find((each) => each.id === id)?.name;
    const inText = await core.searchDocumentText("harbour revenue");
    expect(inText.map((each) => nameOf(each.documentId))).toEqual(MONTHS.slice(0, inText.length));

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const nameOfPassage = (seq: number) =>
        db.get<{ name: string }>(
          "SELECT d.name FROM passages p JOIN documents d ON d.id = p.document_id WHERE p.seq = ?",
          [seq],
        )?.name;
      expect(checkKeywordSearch(db, "harbour revenue", 5).map(nameOfPassage)).toEqual(
        MONTHS.slice(0, 5),
      );
      const vectors = createVectorIndex(db, { id: "same-for-all" });
      const near = Float32Array.of(1, 0);
      vectors.search(near, 5);
      for (const { seq, id } of db.all<{ seq: number; id: string }>(
        "SELECT seq, document_id AS id FROM passages ORDER BY seq",
      )) {
        vectors.add(id, seq, near);
      }
      expect(vectors.search(near, 5).map(({ seq }) => nameOfPassage(seq))).toEqual(
        MONTHS.slice(0, 5),
      );
      const match = keywordQuery("harbour revenue") ?? "";
      const cat = passageCatalog(db, documentDataStamp(db));
      const pages = [0, 5, 10].map((offset) => {
        const page = { offset, count: 5 };
        const bySql = rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, undefined, {
          byDocument: true,
          ...page,
        });
        expect(rankedPageCatalog(db, match, DOCUMENT_NAME_WEIGHT, cat, undefined, page)).toEqual(
          bySql,
        );
        return bySql.hits.map((hit) => nameOf(hit.documentId));
      });
      expect(pages.flat()).toEqual(MONTHS);
    } finally {
      db.close();
    }
  });

  // protects=the same first page however many Documents are alike; fails_when=more alike than a page looks at come in the order they were read
  it("come in the order of their names when thousands are alike", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.listDocuments();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const now = new Date().toISOString();
      const text = "Harbour revenue of the month.";
      db.exec("BEGIN");
      for (let number = 3100; number > 0; number -= 1) {
        const [id, name] = [`document-${number}`, `Sheet ${number}`];
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, status, path, source_kind,
             file_status, keywords_version, created_at, updated_at)
           VALUES (?, ?, ?, 'text', 1, 'ready', ?, 'data-folder', 'available', ?, ?, ?)`,
          [id, id, name, `/${name}.txt`, OWN_INDEX_CURRENT_SINCE, now, now],
        );
        const passage = db.get<{ seq: number }>(
          `INSERT INTO passages (id, document_id, content_hash, position, page_from, page_to,
             window_from, window_to, text, created_at, updated_at)
           VALUES (?, ?, ?, 0, 1, 1, 0, ?, ?, ?, ?) RETURNING seq`,
          [`passage-${number}`, id, id, text.length, text, now, now],
        );
        db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [
          passage?.seq ?? 0,
          keywordText(text),
        ]);
      }
      db.exec("COMMIT");
      const pageAt = (offset: number) =>
        rankedPageSql(db, keywordQuery("harbour") ?? "", DOCUMENT_NAME_WEIGHT, false, undefined, {
          byDocument: false,
          offset,
          count: 3,
        }).hits.map((hit) => hit.documentId);
      expect(pageAt(0)).toEqual(["document-1", "document-2", "document-3"]);
      expect(pageAt(3)).toEqual(["document-4", "document-5", "document-6"]);
    } finally {
      db.close();
    }
  });
});
