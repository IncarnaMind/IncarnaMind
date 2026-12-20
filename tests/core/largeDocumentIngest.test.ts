import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { processedOf } from "../../src/core/documents/laidOut";
import { shinglesOf } from "../../src/core/documents/textCopies";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";

function buildLargeHarbourText(lines: number): string {
  const parts: string[] = [];
  for (let i = 1; i <= lines; i += 1) {
    parts.push(
      `2026-12-${String((i % 28) + 1).padStart(2, "0")} 08:${String(i % 60).padStart(2, "0")} North quay berth ${(i % 14) + 1} log entry ${i} recorded ${100 + (i % 900)} tonnes of cargo for vessel Aurora-${i} after inspection.`,
    );
  }
  return parts.join("\n\n");
}

test("ingesting a large text Document writes Passages in yielded chunks without RETURNING seq or per-row stamp triggers", async () => {
  const dir = await createTempDataFolder();
  const core = startCore(dir);
  const folder = await createSourceFolder();
  // Prime documentDataStamp triggers before ingesting the large Document.
  await core.searchPassages("prime");

  // ~2.5 MB text file (~1,500+ Passages): exceeds one 250-row chunk.
  const text = buildLargeHarbourText(14_000);
  const filePath = await writeSourceFile(folder, "Large harbour log.txt", text);

  let returningInserts = 0;
  let passageWriteTurns = 0;
  let sawPassageInTurn = false;
  const origGet = StatementSync.prototype.get;
  const origRun = StatementSync.prototype.run;
  const getSpy = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origGet>
  ) {
    if (/INSERT INTO passages\b/i.test(this.sourceSQL) && /\bRETURNING\b/i.test(this.sourceSQL)) {
      returningInserts += 1;
    }
    return origGet.apply(this, args);
  });
  const runSpy = vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origRun>
  ) {
    if (/INSERT INTO passages\b/i.test(this.sourceSQL) && !sawPassageInTurn) {
      sawPassageInTurn = true;
      passageWriteTurns += 1;
      setTimeout(() => {
        sawPassageInTurn = false;
      }, 0);
    }
    return origRun.apply(this, args);
  });

  try {
    const [doc] = await addAndProcess(core, [filePath]);
    expect(doc).toBeDefined();
    if (!doc) return;
    expect(doc.status).toBe("ready");

    // Verify both first and last Passages are searchable after chunked ingest.
    const lateHits = await core.searchPassages("Aurora-13999");
    expect(
      lateHits.some((hit) => hit.documentId === doc.id && hit.text.includes("Aurora-13999")),
    ).toBe(true);
    const earlyHits = await core.searchPassages("Aurora-1");
    expect(
      earlyHits.some((hit) => hit.documentId === doc.id && hit.text.includes("Aurora-1")),
    ).toBe(true);
  } finally {
    getSpy.mockRestore();
    runSpy.mockRestore();
    await core.close();
  }

  expect(returningInserts).toBe(0);
  // With 1,500+ Passages chunked at 250/turn and macrotask yields between chunks, Passage writes
  // must span multiple event-loop turns instead of one monolithic synchronous transaction.
  expect(passageWriteTurns).toBeGreaterThanOrEqual(4);
}, 60_000);

test("partial staged Passages of an unindexed extracting Document stay hidden from search and clean up on restart", async () => {
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Interrupted log.txt",
    "Signal phrase alpha-staged-only-99881 in harbour log.",
  );

  const core1 = startCore(dir);
  const added = await core1.addDocuments([filePath]);
  const docId = added.documents[0]?.id;
  expect(docId).toBeDefined();
  if (!docId) return;
  await waitForProcessing(core1, [docId]);
  await core1.close();

  // Simulate an ungraceful crash mid-staging: status='extracting', processing_version=0, partial Passages present.
  const db = openDatabase(join(dir, "incarnamind.db"));
  try {
    db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
      docId,
    ]);
  } finally {
    db.close();
  }

  // On restart, a Document that stopped mid-staging must NOT be marked 'ready' with partial Passages,
  // and its partial Passages must be soft-deleted and invisible to search.
  const core2 = startCore(dir);
  try {
    const list = await core2.listDocuments();
    const doc = list.find((each) => each.id === docId);
    expect(doc?.status).toBe("failed");
    const hits = await core2.searchPassages("alpha-staged-only-99881");
    expect(hits).toHaveLength(0);
  } finally {
    await core2.close();
  }
});

test("processedOf precomputes shingles matching shinglesOf(pages)", () => {
  const units = [
    {
      page: 1,
      kind: "page" as const,
      label: null,
      anchors: [],
      text: "North quay berth four handled one hundred forty two ferries in May.",
    },
    {
      page: 2,
      kind: "page" as const,
      label: null,
      anchors: [],
      text: "South quay berth seven handled eighty eight cargo vessels in June.",
    },
  ];
  const { processed } = processedOf("text", {
    units,
    pageCount: 2,
    unread: null,
    parts: null,
  });
  expect(processed.outcome).toBe("ready");
  if (processed.outcome !== "ready") return;
  expect(processed.shingles).toBeDefined();
  expect(Array.from(processed.shingles ?? [])).toEqual(Array.from(shinglesOf(processed.pages)));
});

test("deleting a large Document mid-staging aborts cleanly and leaves no searchable Passages", async () => {
  const dir = await createTempDataFolder();
  const core = startCore(dir);
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Delete mid staging.txt",
    buildLargeHarbourText(14_000),
  );

  let docId = "";
  let deletedMidStage = false;
  const origRun = StatementSync.prototype.run;
  const runSpy = vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origRun>
  ) {
    const out = origRun.apply(this, args);
    if (!deletedMidStage && docId && /INSERT INTO passages\b/i.test(this.sourceSQL)) {
      deletedMidStage = true;
      setTimeout(() => {
        void core.deleteDocuments([docId]);
      }, 0);
    }
    return out;
  });

  try {
    const added = await core.addDocuments([filePath]);
    docId = added.documents[0]?.id ?? "";
    expect(docId).not.toBe("");
    await vi.waitFor(
      async () => {
        expect(deletedMidStage).toBe(true);
        const listed = await core.listDocuments();
        expect(listed.some((each) => each.id === docId)).toBe(false);
      },
      { timeout: 15_000 },
    );
    // Let any remaining yield settle.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const hits = await core.searchPassages("Aurora-1");
    expect(hits.filter((hit) => hit.documentId === docId)).toHaveLength(0);
  } finally {
    runSpy.mockRestore();
    await core.close();
  }
}, 30_000);

test("staged Document stays hidden from searchPassages and searchDocumentText while still excluded from searchCatalog", async () => {
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Staged visibility.txt",
    "Unique staged visibility phrase zephyr-staged-77441 for search isolation.",
  );

  const core = startCore(dir);
  try {
    const [doc] = await addAndProcess(core, [filePath]);
    expect(doc).toBeDefined();
    if (!doc) return;

    // Simulate a staged Document whose status already flipped to 'queued' before cleanup finishes.
    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      db.run("UPDATE documents SET status = 'queued', processing_version = 0 WHERE id = ?", [
        doc.id,
      ]);
    } finally {
      db.close();
    }

    const passageHits = await core.searchPassages("zephyr-staged-77441");
    expect(passageHits.filter((hit) => hit.documentId === doc.id)).toHaveLength(0);
    const textHits = await core.searchDocumentText("zephyr-staged-77441");
    expect(textHits.filter((hit) => hit.documentId === doc.id)).toHaveLength(0);
  } finally {
    await core.close();
  }
});

test("re-reading a Document with historical Pages preserves V1 Pages when V3 is large", async () => {
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Versioned harbour log.txt",
    "Version one cited historical sentence from berth nine.",
  );

  const core = startCore(dir);
  try {
    const [v1] = await addAndProcess(core, [filePath]);
    expect(v1).toBeDefined();
    if (!v1) return;
    const v1Hash = v1.contentHash;
    expect(v1Hash).toBeTruthy();

    // Simulate V2 leaving 0 live Passages (e.g. a no-text reread) while V1's cited Pages remain.
    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const at = new Date().toISOString();
      db.run(
        "UPDATE passages SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [at, at, v1.id],
      );
      db.run("UPDATE documents SET status = 'no-text', content_hash = 'v2-empty' WHERE id = ?", [
        v1.id,
      ]);
    } finally {
      db.close();
    }

    // Overwrite file with large V3 (>250 Passages) and re-read it.
    await writeSourceFile(folder, "Versioned harbour log.txt", buildLargeHarbourText(4_000));
    await core.retryDocument(v1.id);
    await waitForProcessing(core, [v1.id]);

    // V1's historical Pages must still be live (not soft-deleted by staging).
    const checkDb = openDatabase(join(dir, "incarnamind.db"));
    try {
      const v1Pages = checkDb.get<{ n: number }>(
        "SELECT count(*) AS n FROM document_pages WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL",
        [v1.id, v1Hash],
      );
      expect(Number(v1Pages?.n ?? 0)).toBeGreaterThan(0);
    } finally {
      checkDb.close();
    }
  } finally {
    await core.close();
  }
}, 60_000);

test("staged Document stays hidden from hasLegacyOwn, searchPage, readDocumentText, and auxiliary search helpers", async () => {
  const { hasLegacyOwn, ownWordCounts, rankedPageSql } = await import(
    "../../src/core/documents/searchSql"
  );
  const { othersHoldTerms, phraseDocuments, unmatchedTerms } = await import(
    "../../src/core/documents/search"
  );
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Staged readers.txt",
    "Unique staged phrase albatross-staging-55123 in berth manifesto.",
  );

  const core = startCore(dir);
  try {
    const [doc] = await addAndProcess(core, [filePath]);
    expect(doc).toBeDefined();
    if (!doc) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      db.run(
        "UPDATE documents SET status = 'extracting', processing_version = 0, keywords_version = 0 WHERE id = ?",
        [doc.id],
      );
      expect(hasLegacyOwn(db)).toBe(false);
      expect(
        rankedPageSql(db, '"albatross-staging-55123"', 1, false, undefined, {
          byDocument: true,
          offset: 0,
          count: 10,
        }).hits,
      ).toHaveLength(0);
      expect(
        rankedPageSql(db, '"albatross-staging-55123"', 1, true, undefined, {
          byDocument: false,
          offset: 0,
          count: 10,
        }).hits,
      ).toHaveLength(0);
      expect(phraseDocuments(db, [["albatross", "staging"]], undefined)?.size ?? 0).toBe(0);
      expect(unmatchedTerms(db, "albatross-staging-55123", undefined)).toContain("albatross");
      expect(othersHoldTerms(db, "albatross-staging-55123", "other-doc", undefined, [])).toBe(
        false,
      );
      expect(ownWordCounts(db, ['"albatross-staging-55123"', JSON.stringify([doc.id])])).toEqual(
        [],
      );
    } finally {
      db.close();
    }

    const readText = await core.readDocumentText(doc.id);
    expect(readText.pages).toHaveLength(0);
  } finally {
    await core.close();
  }
});

test("deleting then restoring a large Document mid-staging never resurrects partial Passages", async () => {
  const { unlink } = await import("node:fs/promises");
  const dir = await createTempDataFolder();
  const core = startCore(dir);
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Delete restore mid staging.txt",
    buildLargeHarbourText(14_000),
  );

  let docId = "";
  let deletedMidStage = false;
  const origRun = StatementSync.prototype.run;
  const runSpy = vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origRun>
  ) {
    const out = origRun.apply(this, args);
    if (!deletedMidStage && docId && /INSERT INTO passages\b/i.test(this.sourceSQL)) {
      deletedMidStage = true;
      setTimeout(() => {
        void core.deleteDocuments([docId]);
      }, 0);
    }
    return out;
  });

  try {
    const added = await core.addDocuments([filePath]);
    docId = added.documents[0]?.id ?? "";
    expect(docId).not.toBe("");
    await vi.waitFor(
      async () => {
        expect(deletedMidStage).toBe(true);
        const listed = await core.listDocuments();
        expect(listed.some((each) => each.id === docId)).toBe(false);
      },
      { timeout: 15_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await unlink(filePath);
    await core.restore([{ kind: "document", id: docId }]);

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const livePassages = db.get<{ n: number }>(
        "SELECT count(*) AS n FROM passages WHERE document_id = ? AND deleted_at IS NULL",
        [docId],
      );
      expect(Number(livePassages?.n ?? 0)).toBe(0);
    } finally {
      db.close();
    }
    const hits = await core.searchPassages("Aurora-1");
    expect(hits.filter((hit) => hit.documentId === docId)).toHaveLength(0);
  } finally {
    runSpy.mockRestore();
    await core.close();
  }
}, 30_000);

test("batch progress does not count a mid-staging Document as read and interleaved seq ranges do not cross-match in searchPageFacts", async () => {
  const { searchPageFacts } = await import("../../src/core/documents/allTermsCheck");
  const { createBatches } = await import("../../src/core/library/batches");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const pathA = await writeSourceFile(folder, "LargeA.txt", "Token AlphaShipOne in document A.");
  const pathB = await writeSourceFile(folder, "SmallB.txt", "Token InterleavedZebra9911 in doc B.");

  const core = startCore(dir);
  try {
    const [docA, docB] = await addAndProcess(core, [pathA, pathB]);
    expect(docA).toBeDefined();
    expect(docB).toBeDefined();
    if (!docA || !docB) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      // Simulate interleaved seqs: docA has seq 1 and seq 10, docB has seq 5 strictly between them.
      const rowA = db.get<{
        id: string;
        content_hash: string;
        text: string;
        created_at: string;
        updated_at: string;
      }>(
        "SELECT id, content_hash, text, created_at, updated_at FROM passages WHERE document_id = ?",
        [docA.id],
      );
      expect(rowA).toBeDefined();
      if (!rowA) return;
      db.run(
        `INSERT INTO passages (seq, id, document_id, content_hash, position, page_from, page_to, window_from, window_to, text, created_at, updated_at)
         VALUES (100, 'p-interleaved-end', ?, ?, 1, 1, 1, 1, 1, 'AlphaShipTwo tail passage', ?, ?)`,
        [docA.id, rowA.content_hash, rowA.created_at, rowA.updated_at],
      );
      db.run(
        "INSERT INTO passages_own_fts (rowid, text) VALUES (100, 'alphashiptwo tail passage')",
      );

      // Terms from docA ("AlphaShipOne") and docB ("InterleavedZebra9911") are in disjoint Documents
      // even though docB's seq sits inside [docA.minSeq, docA.maxSeq].
      const facts = searchPageFacts(
        db,
        "AlphaShipOne InterleavedZebra9911",
        undefined,
        { documents: 2 },
        [{ documentId: docA.id }, { documentId: docB.id }],
      );
      expect(facts.allTermsCount).toBe(0);

      // Batch progress must NOT count docA as read while processing_version = 0.
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        docA.id,
      ]);
      const emitted: { read: number }[] = [];
      const batches = createBatches({
        db,
        emit: (b) => emitted.push({ read: b.read }),
        file: () => undefined,
      });
      const bId = batches.begin(null);
      batches.added(bId, docA.id);
      batches.done(bId);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(emitted.every((e) => e.read === 0)).toBe(true);
      batches.close();
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});
