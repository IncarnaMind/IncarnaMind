/**
 * A Document's copy read a part at a time (#4392): the same text as one read of it gives, byte
 * for byte, for every kind; never text of two versions when the Document changes between two
 * parts; and nothing more read once the reading is stopped.
 */
import { randomUUID } from "node:crypto";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { documentTextOf } from "../../src/core/agents/conversationFilesGather";
import {
  ANOTHER_VERSION,
  documentTextInPages,
} from "../../src/core/agents/conversationFilesPagedText";
import {
  readUnitsInPages,
  UNITS_READ_BYTES,
  UNITS_READ_ROWS,
} from "../../src/core/documents/unitsInPages";
import type { Database } from "../../src/core/storage";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { libraryOf, oneUnit, paceOf } from "../helpers/documentText";
import { buildPdf } from "../helpers/pdf";

const FIXTURES = join(__dirname, "../fixtures/formats");

const VTT = `WEBVTT

00:00:01.000 --> 00:00:04.000
<v Ana>We agreed on the budget 😀 for the north site.

00:00:05.000 --> 00:00:08.000
<v Ben>预算已经确定了，北区先开始 🏗️。

00:00:09.000 --> 00:00:12.000
<v Ana>Then 𝒳 marks the place we start.
`;

const MIXED = Array.from(
  { length: 120 },
  (_, line) =>
    `Line ${line}: 收入增长了百分之${line % 17} 😀👩‍👩‍👧 𝒳 — the ${line % 5}th region's note.\n`,
).join("");

describe("a Document's copy read a part at a time (#4392)", () => {
  it("is the text one read gives, byte for byte, for every kind and every part size", {
    timeout: 120_000,
  }, async () => {
    const library = await libraryOf(async (core, sourceDir) => {
      const pdf = await writeSourceFile(
        sourceDir,
        "Revenue.pdf",
        buildPdf([
          { lines: ["Revenue reached 42 million.", "Costs held at 30 million."] },
          { chineseLines: ["第二页：收入达到四千二百万。"] },
          { lines: ["The third page closes the review."] },
        ]),
      );
      const slides = join(sourceDir, "Quarterly Research Update.pptx");
      await copyFile(join(FIXTURES, "Quarterly Research Update.pptx"), slides);
      const workbook = join(sourceDir, "Regional Revenue.xlsx");
      await copyFile(join(FIXTURES, "Regional Revenue.xlsx"), workbook);
      const transcript = await writeSourceFile(sourceDir, "Budget call.vtt", VTT);
      const mixed = await writeSourceFile(sourceDir, "收入笔记.md", `# 收入笔记\n\n${MIXED}`);
      const added = await addAndProcess(core, [pdf, slides, workbook, transcript, mixed]);
      for (const each of added) expect(each.status, each.name).toBe("ready");
      const call = added.find((each) => each.name.startsWith("Budget call"));
      if (!call) throw new Error("No Transcript.");
      await core.setTranscriptSpeakers({
        documentId: call.id,
        speakers: { labels: { Ana: "Ana Silva", Ben: "王贝" }, lines: {} },
      });
      return added.map((each) => each.id);
    });
    try {
      const kinds = library.ids.map((id) => library.documents.get(id).kind);
      expect(kinds).toEqual(["pdf", "pptx", "xlsx", "transcript", "markdown"]);
      const transcriptId = library.ids[3] ?? "";
      expect(library.source.speakersOf(transcriptId)?.labels.Ana).toBe("Ana Silva");

      // Part sizes from one byte, which ends a part inside every character longer than a byte
      // (a surrogate pair is four), to the size the app uses.
      for (const id of library.ids) {
        const whole = documentTextOf(library.source, id);
        const notRead = documentTextOf(library.source, id, "pages 3–4 (too large to read)");
        expect(whole.length).toBeGreaterThan(0);
        const bytes = textBytes(library.db, id);
        for (const partBytes of [1, 2, 3, 5, 64, 4096, undefined]) {
          // A Document that fits one part is read at once.
          const fits = bytes <= (partBytes ?? UNITS_READ_BYTES);
          const pace = paceOf(partBytes);
          const paged = await documentTextInPages(library.source, id, undefined, pace);
          expect(paged, `${id} in parts of ${partBytes}`).toBe(whole);
          expect(
            await documentTextInPages(library.source, id, "pages 3–4 (too large to read)", pace),
          ).toBe(notRead);
          expect(pace.yields > 1).toBe(!fits);
          // The Units themselves, their places included, as one read gives them.
          const units = await library.documents.readUnitsInPages(id, paceOf(partBytes));
          expect(units).toEqual({ kind: "read", ...library.documents.readUnits(id) });
        }
      }
      expect(documentTextOf(library.source, transcriptId)).toContain("Ana Silva");
      expect(documentTextOf(library.source, library.ids[4] ?? "")).toContain("😀👩‍👩‍👧 𝒳");

      // A Document kept only as Passages: no Units, its copy from its Passages.
      const mixedId = library.ids[4] ?? "";
      library.db.run(
        "UPDATE document_pages SET deleted_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [new Date().toISOString(), mixedId],
      );
      const fromPassages = documentTextOf(library.source, mixedId, "part of it");
      expect(fromPassages).toContain("[Not read: part of it]");
      expect(fromPassages).toContain("收入增长了");
      // No Units fits one part: its copy is read at once, from its Passages, as before.
      expect(await documentTextInPages(library.source, mixedId, "part of it", paceOf(3))).toBe(
        fromPassages,
      );
    } finally {
      library.close();
    }
  });

  describe("when its Document changes between two parts", () => {
    /** A Document of fifty 4 kB pages, read in parts of about 16 kB. */
    const fiftyPages = () =>
      libraryOf(async (core, sourceDir, dataDir) => {
        const built = await buildSyntheticLibrary(core, dataDir, sourceDir, 1, 1, [200_000]);
        return [...built.documentIds];
      });

    it("reads the new version again from its start when the Document was edited", async () => {
      const library = await fiftyPages();
      try {
        const id = library.ids[0] ?? "";
        const reads = countReads(library.source);
        const pace = paceOf(16_000, (count) => {
          if (count === 3) editDocument(library.db, id, "The edited text. ".repeat(300));
        });
        const paged = await documentTextInPages(reads.source, id, undefined, pace);
        expect(paged).toBe(documentTextOf(library.source, id));
        expect(paged).toContain("The edited text.");
        expect(paged).not.toContain("Document 0, line");
        expect(reads.count).toBe(2);
      } finally {
        library.close();
      }
    });

    it("reads it again when a new reader kept another reading under the same version", async () => {
      const library = await fiftyPages();
      try {
        const id = library.ids[0] ?? "";
        const reads = countReads(library.source);
        const parts = paceOf(16_000);
        await documentTextInPages(library.source, id, undefined, parts);
        // Its first page read again just before the last part is read: the last part reads
        // as it should, so only the comparison at the end sees that the first is gone.
        const firstPageAgain = (count: number) => {
          if (count === parts.yields) readAgain(library.db, id, (text) => text.toUpperCase(), 1);
        };
        expect(
          await library.documents.readUnitsInPages(id, paceOf(16_000, firstPageAgain)),
        ).toEqual({ kind: "changed" });
        const pace = paceOf(16_000, (count) => {
          if (count === parts.yields) readAgain(library.db, id, (text) => text.toUpperCase());
        });
        const paged = await documentTextInPages(reads.source, id, undefined, pace);
        expect(paged).toBe(documentTextOf(library.source, id));
        expect(paged).toContain("DOCUMENT 0, LINE 1:");
        expect(paged).not.toContain("Document 0, line");
        expect(reads.count).toBe(2);
      } finally {
        library.close();
      }
    });

    it("gives no text when the Document was deleted", async () => {
      const library = await fiftyPages();
      try {
        const id = library.ids[0] ?? "";
        const pace = paceOf(16_000, (count) => {
          if (count === 4) {
            library.db.run("UPDATE documents SET deleted_at = ? WHERE id = ?", [
              new Date().toISOString(),
              id,
            ]);
          }
        });
        expect(await documentTextInPages(library.source, id, undefined, pace)).toBeNull();
        expect(pace.yields).toBe(4);
      } finally {
        library.close();
      }
    });

    it("gives no text when it changes on every reading", async () => {
      const library = await fiftyPages();
      try {
        const id = library.ids[0] ?? "";
        const reads = countReads(library.source);
        // Each version as long as the first, so that each reading takes more than one part.
        const pace = paceOf(16_000, (count) => {
          if (count % 2 === 0) editDocument(library.db, id, `Version ${count}. `.repeat(400));
        });
        expect(await documentTextInPages(reads.source, id, undefined, pace)).toBeNull();
        expect(reads.count).toBe(3);
      } finally {
        library.close();
      }
    });

    it("never joins two versions of one long Unit read in slices", async () => {
      const library = await fiftyPages();
      try {
        const id = library.ids[0] ?? "";
        oneUnit(library.db, id);
        const whole = documentTextOf(library.source, id);
        expect(await documentTextInPages(library.source, id, undefined, paceOf(7_000))).toBe(whole);
        const edited = paceOf(7_000, (count) => {
          if (count === 5) readAgain(library.db, id, (text) => text.toUpperCase());
        });
        expect(await library.documents.readUnitsInPages(id, edited)).toEqual({ kind: "changed" });
        const replaced = paceOf(7_000, (count) => {
          if (count === 5) {
            library.db.run("UPDATE document_pages SET text = ? WHERE document_id = ?", [
              "short",
              id,
            ]);
          }
        });
        expect(await library.documents.readUnitsInPages(id, replaced)).toEqual({
          kind: "changed",
        });
      } finally {
        library.close();
      }
    });
  });

  it("reads nothing more once it is stopped, between parts or between slices", async () => {
    const library = await libraryOf(async (core, sourceDir, dataDir) => {
      const sizes = [200_000, 200_000];
      const built = await buildSyntheticLibrary(core, dataDir, sourceDir, 2, 1, sizes);
      return [...built.documentIds];
    });
    try {
      const [pages, long] = library.ids;
      oneUnit(library.db, long ?? "");
      for (const id of [pages ?? "", long ?? ""]) {
        let stopped = false;
        const pace = Object.assign(
          paceOf(16_000, (count) => {
            if (count === 3) stopped = true;
          }),
          { stopped: () => stopped },
        );
        expect(await library.documents.readUnitsInPages(id, pace)).toEqual({ kind: "stopped" });
        expect(pace.yields).toBe(3);
        expect(await documentTextInPages(library.source, id, undefined, pace)).toBeNull();
      }
    } finally {
      library.close();
    }
  });
  // protects=a Document of very many short Units, then one longer than a part that starts with U+FEFF, reads in parts as one read gives it, a bounded number of its Units at a time (#4392); fails_when=the read throws, its text differs, or one part takes more Units than the bound
  it("reads 200,000 short Units, then one long line, as one read gives them", {
    timeout: 120_000,
  }, async () => {
    const library = await libraryOf(async (core, sourceDir, dataDir) => [
      ...(await buildSyntheticLibrary(core, dataDir, sourceDir, 1, 1, [2_000])).documentIds,
    ]);
    try {
      const id = library.ids[0] ?? "";
      const count = 200_000;
      manyUnits(library.db, id, count, `\uFEFF${"x".repeat(UNITS_READ_BYTES + 10)}`);
      const pace = paceOf(undefined);
      const read = await library.documents.readUnitsInPages(id, pace);
      expect(read).toEqual({ kind: "read", ...library.documents.readUnits(id) });
      expect(pace.yields).toBeGreaterThanOrEqual(count / UNITS_READ_ROWS);
    } finally {
      library.close();
    }
  });
  // protects=a Document of many short Units whose text together fits one part still reads a bounded number of Units at a time, not all of them in one read (#4392); fails_when=it takes the one-part shortcut by its bytes alone
  it("reads 200,001 one-character Units a bounded number at a time", {
    timeout: 120_000,
  }, async () => {
    const library = await libraryOf(async (core, sourceDir, dataDir) => [
      ...(await buildSyntheticLibrary(core, dataDir, sourceDir, 1, 1, [2_000])).documentIds,
    ]);
    try {
      const id = library.ids[0] ?? "";
      const count = 200_000;
      manyUnits(library.db, id, count, "x");
      expect(textBytes(library.db, id)).toBeLessThan(UNITS_READ_BYTES);
      const pace = paceOf(undefined);
      const read = await library.documents.readUnitsInPages(id, pace);
      expect(read).toEqual({ kind: "read", ...library.documents.readUnits(id) });
      expect(pace.yields).toBeGreaterThanOrEqual(count / UNITS_READ_ROWS);
    } finally {
      library.close();
    }
  });
  // protects=a streamed read ends at the row its reader turns down, and the same read can run again at once (#4392); fails_when=the rows after it are still read, or the next read of the statement fails
  it("ends a streamed read where its reader stops it", async () => {
    const library = await libraryOf(async () => []);
    try {
      const sql =
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) SELECT i FROM n";
      for (const stopAt of [3, 50]) {
        const seen: number[] = [];
        library.db.eachRow?.(sql, [], (row) => {
          seen.push(Number(row[0]));
          if (seen.length === stopAt) return false;
        });
        expect(seen).toEqual(Array.from({ length: stopAt }, (_, index) => index + 1));
      }
    } finally {
      library.close();
    }
  });
  // protects=a database whose driver cannot stream rows still reads a Document's Units, in parts, as one read gives them (#4392); fails_when=the read throws without the streamed read, or its Units differ
  it("reads in parts where the database cannot stream rows", async () => {
    const library = await libraryOf(async (core, sourceDir, dataDir) => [
      ...(await buildSyntheticLibrary(core, dataDir, sourceDir, 1, 1, [2_000])).documentIds,
    ]);
    try {
      const id = library.ids[0] ?? "";
      const { eachRow: _streams, ...rest } = library.db;
      const unstreamed: Database = rest;
      const toUnit = (row: { page: number | null; text: string }) => ({
        page: row.page,
        text: row.text,
      });
      const pace = paceOf(undefined);
      const read = await readUnitsInPages(unstreamed, id, toUnit, pace);
      expect(read).toEqual(await readUnitsInPages(library.db, id, toUnit, paceOf(undefined)));
      expect(read.kind === "read" && read.units.length).toBeGreaterThan(0);
      expect(pace.yields).toBeGreaterThan(0);
    } finally {
      library.close();
    }
  });
  // protects=a Document kept only as Passages is laid out from the Passages of the version its read found: a new version kept just after its Units are read is read again, and with the version planned it is another version, never the new text under the old version (#4392); fails_when=the new version's Passages are given as the text of the version planned
  it("reads a Document kept only as Passages from the version it found", async () => {
    const library = await libraryOf(async (core, sourceDir) => {
      const notes = await writeSourceFile(sourceDir, "收入笔记.md", `# 收入笔记\n\n${MIXED}`);
      return (await addAndProcess(core, [notes])).map((each) => each.id);
    });
    try {
      const id = library.ids[0] ?? "";
      library.db.run(
        "UPDATE document_pages SET deleted_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [new Date().toISOString(), id],
      );
      const planned = library.documents.readUnits(id).contentHash;
      const before = await documentTextInPages(library.source, id, undefined, paceOf(undefined));
      expect(before).toContain("收入增长了");
      const NEW_TEXT = "Replacement text from the new version.";
      let kept = false;
      const source = {
        ...library.source,
        readUnitsInPages: async (...args: Parameters<typeof library.source.readUnitsInPages>) => {
          const read = await library.source.readUnitsInPages(...args);
          if (!kept) {
            kept = true;
            passagesOfNewVersion(library.db, id, NEW_TEXT);
          }
          return read;
        },
      };
      expect(await documentTextInPages(source, id, undefined, paceOf(undefined), planned)).toBe(
        ANOTHER_VERSION,
      );
      expect(kept).toBe(true);
      expect(await documentTextInPages(library.source, id, undefined, paceOf(undefined))).toBe(
        NEW_TEXT,
      );
    } finally {
      library.close();
    }
  });
});

function countReads<S extends { readUnitsInPages: (...args: never[]) => unknown }>(source: S) {
  const counter = { count: 0, source };
  counter.source = {
    ...source,
    readUnitsInPages: ((...args: Parameters<S["readUnitsInPages"]>) => {
      counter.count += 1;
      return source.readUnitsInPages(...args);
    }) as S["readUnitsInPages"],
  };
  return counter;
}

/** Another version of the Document's text, as a re-read of its changed file keeps it. */
function editDocument(db: Database, id: string, text: string): void {
  const hash = `edited-${randomUUID()}`;
  db.transaction(() => {
    db.run("UPDATE documents SET content_hash = ? WHERE id = ?", [hash, id]);
    db.run(
      "UPDATE document_pages SET content_hash = ?, text = ? WHERE document_id = ? AND deleted_at IS NULL",
      [hash, text, id],
    );
  });
}

/**
 * The same version read again by a newer reader: its pages kept anew under the same hash, the
 * old ones put away, as a scanned page read again is.
 */
function readAgain(
  db: Database,
  id: string,
  change: (text: string) => string,
  onlyPage?: number,
): void {
  const nowIso = new Date().toISOString();
  db.transaction(() => {
    const rows = db.all<{ id: string; text: string }>(
      `SELECT id, text FROM document_pages WHERE document_id = ? AND deleted_at IS NULL
       AND (? IS NULL OR page = ?) ORDER BY page`,
      [id, onlyPage ?? null, onlyPage ?? null],
    );
    for (const row of rows) {
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
         SELECT ?, document_id, content_hash, page, kind, label, anchors, scale_marker, ?, ?, ?, version_at
         FROM document_pages WHERE id = ?`,
        [randomUUID(), change(row.text), nowIso, nowIso, row.id],
      );
      db.run("UPDATE document_pages SET deleted_at = ? WHERE id = ?", [nowIso, row.id]);
    }
  });
}

/** The bytes of a Document's current text, as the reading in parts counts them. */
function textBytes(db: Database, id: string): number {
  return (
    db.get<{ bytes: number }>(
      `SELECT coalesce(sum(octet_length(p.text)), 0) AS bytes FROM documents d
       JOIN document_pages p ON p.document_id = d.id AND p.content_hash = d.content_hash
       WHERE d.id = ? AND p.deleted_at IS NULL`,
      [id],
    )?.bytes ?? 0
  );
}

/** The Document's Units made `count` one-character ones, then `last`, as a long Markdown file keeps them. */
function manyUnits(db: Database, id: string, count: number, last: string): void {
  const hash = db.get<{ content_hash: string }>("SELECT content_hash FROM documents WHERE id = ?", [
    id,
  ])?.content_hash;
  if (!hash) throw new Error("No such Document");
  const now = new Date().toISOString();
  db.transaction(() => {
    db.run("DELETE FROM document_pages WHERE document_id = ?", [id]);
    for (let n = 0; n <= count; n += 1) {
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
         VALUES (?, ?, ?, ?, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
        [randomUUID(), id, hash, n + 1, n < count ? String(n % 10) : last, now, now, now],
      );
    }
  });
}

/** Another version of a Document kept only as Passages: its one Passage, of the new version. */
function passagesOfNewVersion(db: Database, id: string, text: string): void {
  const hash = `edited-${randomUUID()}`;
  db.transaction(() => {
    db.run("UPDATE documents SET content_hash = ? WHERE id = ?", [hash, id]);
    db.run(
      `UPDATE passages SET content_hash = ?, text = ? WHERE document_id = ? AND deleted_at IS NULL
       AND id = (SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position LIMIT 1)`,
      [hash, text, id, id],
    );
    db.run(
      "UPDATE passages SET deleted_at = ? WHERE document_id = ? AND deleted_at IS NULL AND content_hash <> ?",
      [new Date().toISOString(), id, hash],
    );
  });
}
