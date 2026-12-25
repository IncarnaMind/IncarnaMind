import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { processedOf } from "../../src/core/documents/laidOut";
import { shinglesOf } from "../../src/core/documents/textShingles";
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

  // Simulate a second ungraceful crash mid-staging (#5195), so it isn't read again by itself:
  // status='extracting', processing_version=0, partial Passages present.
  const db = openDatabase(join(dir, "incarnamind.db"));
  try {
    db.run(
      `UPDATE documents SET status = 'extracting', processing_version = 0,
         failure_reason = 'app-stopped' WHERE id = ?`,
      [docId],
    );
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

test("post-commit error in finalize() leaves committed Passages, Pages, and fingerprint intact (PRRT_kwDOKLbEUc7Grm1-)", async () => {
  const { createChunkedRecorder, failStaged } = await import(
    "../../src/core/documents/chunkedRecord"
  );
  const { createTextCopies } = await import("../../src/core/documents/textCopies");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Post-commit finalize.txt",
    buildLargeHarbourText(600),
  );

  const core = startCore(dir);
  try {
    const [doc] = await addAndProcess(core, [filePath]);
    expect(doc).toBeDefined();
    if (!doc?.contentHash) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const copies = createTextCopies(db, () => new Date().toISOString());
      const beforePassages = Number(
        db.get<{ n: number }>(
          "SELECT count(*) AS n FROM passages WHERE document_id = ? AND deleted_at IS NULL",
          [doc.id],
        )?.n ?? 0,
      );
      const beforePages = Number(
        db.get<{ n: number }>(
          "SELECT count(*) AS n FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
          [doc.id],
        )?.n ?? 0,
      );
      expect(beforePassages).toBeGreaterThan(0);
      expect(beforePages).toBeGreaterThan(0);

      // Direct failStaged on an already-finalized Document (processing_version != 0) must be a no-op.
      const res = failStaged(db, () => new Date().toISOString(), doc.id, doc.contentHash);
      expect(res).toEqual({ owned: false, markedFailed: false });
      expect(
        Number(
          db.get<{ n: number }>(
            "SELECT count(*) AS n FROM passages WHERE document_id = ? AND deleted_at IS NULL",
            [doc.id],
          )?.n ?? 0,
        ),
      ).toBe(beforePassages);
      expect(
        Number(
          db.get<{ n: number }>(
            "SELECT count(*) AS n FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
            [doc.id],
          )?.n ?? 0,
        ),
      ).toBe(beforePages);

      // End-to-end chunkedRecorder: finalize() commits (processing_version = 1) then throws post-commit.
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        doc.id,
      ]);
      const errors: unknown[] = [];
      let done!: () => void;
      const settled = new Promise<void>((resolve) => {
        done = resolve;
      });
      const rec = createChunkedRecorder({
        db,
        now: () => new Date().toISOString(),
        index: () => undefined,
        isClosed: () => false,
        isStillStaging: () => true,
        versionAt: () => new Date().toISOString(),
        onDiscard: () => undefined,
        onFailed: (documentId, contentHash, error) => {
          const { owned } = failStaged(db, () => new Date().toISOString(), documentId, contentHash);
          if (owned) copies.forget({ documentId, contentHash });
          errors.push(error);
          done();
        },
      });
      rec.start(
        { task: "process", documentId: doc.id, kind: "text", file: filePath },
        {
          outcome: "ready",
          contentHash: doc.contentHash,
          size: doc.size,
          pageCount: 1,
          creationDate: null,
          title: null,
          properties: null,
          reference: { type: "document" },
          passages: [
            {
              position: 0,
              pageFrom: 1,
              pageTo: 1,
              windowFrom: 0,
              windowTo: 0,
              text: "Committed harbour passage after finalize transaction.",
              keywords: "committed harbour passage after finalize transaction",
              ownKeywords: "committed harbour passage after finalize transaction",
            },
          ],
          pages: [
            {
              page: 1,
              kind: "page",
              label: null,
              anchors: [],
              text: "Committed harbour page text.",
            },
          ],
          unread: null,
          parts: null,
        },
        () => {
          // Simulate record() committing the final transaction, then fileAnnotations throwing post-commit.
          db.transaction(() => {
            copies.record({ documentId: doc.id, contentHash: doc.contentHash as string }, [
              { text: "Committed harbour page text." },
            ]);
            db.run(
              "UPDATE documents SET status = 'ready', processing_version = 1, updated_at = ? WHERE id = ?",
              [new Date().toISOString(), doc.id],
            );
          });
          throw new Error("simulated post-commit fileAnnotations failure");
        },
      );
      await settled;

      expect(errors).toHaveLength(1);
      const finalRow = db.get<{ status: string; processing_version: number }>(
        "SELECT status, processing_version FROM documents WHERE id = ?",
        [doc.id],
      );
      expect(finalRow).toEqual({ status: "ready", processing_version: 1 });
      expect(
        Number(
          db.get<{ n: number }>(
            "SELECT count(*) AS n FROM passages WHERE document_id = ? AND deleted_at IS NULL",
            [doc.id],
          )?.n ?? 0,
        ),
      ).toBe(1);
      expect(
        Number(
          db.get<{ n: number }>(
            "SELECT count(*) AS n FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
            [doc.id],
          )?.n ?? 0,
        ),
      ).toBe(1);
      expect(
        Number(
          db.get<{ n: number }>(
            "SELECT count(*) AS n FROM text_fingerprints WHERE document_id = ? AND deleted_at IS NULL",
            [doc.id],
          )?.n ?? 0,
        ),
      ).toBe(1);
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
}, 30_000);

test("staged Document stays hidden from textCopies, fingerprints, scanned/cell readers, and pause/close cleanup forgets fingerprints (PRRT_kwDOKLbEUc7GrYbm)", async () => {
  const { createTextCopies } = await import("../../src/core/documents/textCopies");
  const { cleanupStagedOnClose } = await import("../../src/core/documents/chunkedRecord");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const body = buildLargeHarbourText(60);
  const fileA = await writeSourceFile(folder, "CopyA.txt", body);
  const fileB = await writeSourceFile(folder, "CopyB.txt", `${body}\n\nExtra trailing line.`);

  const core = startCore(dir);
  try {
    const [docA, docB] = await addAndProcess(core, [fileA, fileB]);
    expect(docA).toBeDefined();
    expect(docB).toBeDefined();
    if (!docA || !docB || !docA.contentHash || !docB.contentHash) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const copies = createTextCopies(db, () => new Date().toISOString());

      // Mark docA as mid-staging (processing_version = 0) and remove its fingerprint.
      db.run("DELETE FROM text_fingerprints WHERE document_id = ?", [docA.id]);
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        docA.id,
      ]);

      // 1. nextMissing / fillNext must skip staged docA.
      expect(copies.anyMissing()).toBe(false);
      expect(copies.fillNext()).toBe("done");

      // 2. holding() with staged docA as checked source must NOT read partial Pages or persist a fingerprint.
      expect(
        copies.holding([{ documentId: docA.id, contentHash: docA.contentHash }], null, new Set()),
      ).toEqual([]);
      const persisted = db.get<{ n: number }>(
        "SELECT count(*) AS n FROM text_fingerprints WHERE document_id = ?",
        [docA.id],
      );
      expect(Number(persisted?.n ?? 0)).toBe(0);

      // 3. Even if a stale fingerprint row existed for staged docA, holding() must NOT return docA as a copy of docB.
      db.run(
        `INSERT INTO text_fingerprints (id, document_id, content_hash, shingles, sample, created_at, updated_at)
         SELECT 'fp-staged-a', ?, ?, shingles, sample, created_at, updated_at
         FROM text_fingerprints WHERE document_id = ? LIMIT 1`,
        [docA.id, docA.contentHash, docB.id],
      );
      expect(
        copies.holding([{ documentId: docB.id, contentHash: docB.contentHash }], null, new Set()),
      ).not.toContain(docA.id);

      // 4. Scanned text reader must return empty pages while processing_version = 0.
      db.run(
        `UPDATE document_pages SET label = json_object('scan', json_object('reader', 'test-ocr'))
         WHERE document_id = ? AND deleted_at IS NULL`,
        [docA.id],
      );
      const scanned = await core.readScannedText(docA.id);
      expect(scanned.pages).toHaveLength(0);

      // 5. Close cleanup must also forget any stored fingerprint for the staged Document.
      cleanupStagedOnClose(db, () => new Date().toISOString());
      const fpAfterClose = db.get<{ n: number }>(
        "SELECT count(*) AS n FROM text_fingerprints WHERE document_id = ?",
        [docA.id],
      );
      expect(Number(fpAfterClose?.n ?? 0)).toBe(0);

      // 6. Pause cleanup on a Linked folder must also forget any stored fingerprint for a staged Document.
      const linkedDir = await createSourceFolder();
      await writeSourceFile(linkedDir, "PausedCopy.txt", body);
      const linked = await core.addLinkedFolder(linkedDir);
      await vi.waitFor(
        async () => {
          const listed = await core.listDocuments();
          expect(
            listed.some((each) => each.linkedFolderId === linked.id && each.status === "ready"),
          ).toBe(true);
        },
        { timeout: 15_000 },
      );
      const linkedDoc = (await core.listDocuments()).find(
        (each) => each.linkedFolderId === linked.id,
      );
      expect(linkedDoc).toBeDefined();
      if (!linkedDoc) return;
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        linkedDoc.id,
      ]);
      await core.setLinkedFolderPaused(linked.id, true);
      const fpAfterPause = db.get<{ n: number }>(
        "SELECT count(*) AS n FROM text_fingerprints WHERE document_id = ?",
        [linkedDoc.id],
      );
      expect(Number(fpAfterPause?.n ?? 0)).toBe(0);
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});

test("direct search paths and direct Passage readers exclude staged Documents before ranking and limiting (PRRT_kwDOKLbEUc7GrYbp)", async () => {
  const { keywordSearch } = await import("../../src/core/documents/search");
  const { textSearch } = await import("../../src/core/documents/textSearch");
  const { createLanguageScanner } = await import("../../src/core/documents/languageScan");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const stagedPath = await writeSourceFile(
    folder,
    "Staged direct.txt",
    "DirectSearchToken9911 appears five times in this harbour logistics report about maritime shipments, berth schedules, and vessel inspections: DirectSearchToken9911 DirectSearchToken9911 DirectSearchToken9911 DirectSearchToken9911.",
  );
  const livePath = await writeSourceFile(
    folder,
    "Live direct.txt",
    "DirectSearchToken9911 appears once in the finalized document.",
  );

  const core = startCore(dir);
  try {
    const [stagedDoc, liveDoc] = await addAndProcess(core, [stagedPath, livePath]);
    expect(stagedDoc).toBeDefined();
    expect(liveDoc).toBeDefined();
    if (!stagedDoc || !liveDoc || !stagedDoc.contentHash) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        stagedDoc.id,
      ]);

      // With limit=1, stagedDoc (higher term frequency) must be excluded BEFORE ranking/limiting so liveDoc wins.
      const kwSeqs = keywordSearch(db, "DirectSearchToken9911", 1);
      expect(kwSeqs).toHaveLength(1);
      const kwDoc = db.get<{ document_id: string }>(
        "SELECT document_id FROM passages WHERE seq = ?",
        [kwSeqs[0] as number],
      );
      expect(kwDoc?.document_id).toBe(liveDoc.id);

      const textHits = textSearch(db, "DirectSearchToken9911", 1);
      expect(textHits).toHaveLength(1);
      expect(textHits[0]?.documentId).toBe(liveDoc.id);

      // Direct Passage reader languageScan must exclude staged Documents.
      const scanner = createLanguageScanner(db);
      const staged = [{ id: stagedDoc.id, content_hash: stagedDoc.contentHash }];
      expect(scanner.searchableLanguages(() => staged, null)).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});

test("failStaged records supported DocumentFailureReason 'processing-error' (PRRT_kwDOKLbEUc7Grm2B)", async () => {
  const { failStaged } = await import("../../src/core/documents/chunkedRecord");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(folder, "Fail reason.txt", "Some harbour log text.");

  const core = startCore(dir);
  try {
    const [doc] = await addAndProcess(core, [filePath]);
    expect(doc).toBeDefined();
    if (!doc?.contentHash) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        doc.id,
      ]);
      failStaged(db, () => new Date().toISOString(), doc.id, doc.contentHash);
      const row = db.get<{ status: string; failure_reason: string | null }>(
        "SELECT status, failure_reason FROM documents WHERE id = ?",
        [doc.id],
      );
      expect(row).toEqual({ status: "failed", failure_reason: "processing-error" });
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});

test("cited V1 Pages stay readable via readVersionText after V3 is staged, fails, or is cancelled (4992996127)", async () => {
  const { clearStaged, failStaged } = await import("../../src/core/documents/chunkedRecord");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Cited V1 preserved.txt",
    "Version one cited historical sentence from berth nine.",
  );

  const core = startCore(dir);
  try {
    const [v1] = await addAndProcess(core, [filePath]);
    expect(v1).toBeDefined();
    if (!v1?.contentHash) return;
    const v1Hash = v1.contentHash;

    // Sequence: ready V1 -> V2 with no text (0 live Passages, V1 cited Pages still live) -> V3 staged.
    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const at = new Date().toISOString();
      db.run(
        "UPDATE passages SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [at, at, v1.id],
      );
      db.run(
        "UPDATE documents SET status = 'no-text', content_hash = 'v2-empty', updated_at = ? WHERE id = ?",
        [at, v1.id],
      );

      const stageV3 = (v3Hash: string) => {
        const ts = new Date().toISOString();
        db.run(
          "UPDATE documents SET status = 'extracting', processing_version = 0, updated_at = ? WHERE id = ?",
          [ts, v1.id],
        );
        db.run(
          `INSERT INTO passages (id, document_id, content_hash, position, page_from, page_to, window_from, window_to, text, created_at, updated_at)
           VALUES (?, ?, ?, 0, 1, 1, 0, 0, 'Incoming V3 staged passage', ?, ?)`,
          [`p-${v3Hash}`, v1.id, v3Hash, ts, ts],
        );
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, text, version_at, created_at, updated_at)
           VALUES (?, ?, ?, 1, 'page', NULL, '[]', 'Incoming V3 staged page', ?, ?, ?)`,
          [`dp-${v3Hash}`, v1.id, v3Hash, ts, ts, ts],
        );
      };

      // 1. After V3 fails via failStaged(v3Hash), V1's cited Page is still readable while V3's is removed.
      stageV3("v3-fail-hash");
      failStaged(db, () => new Date().toISOString(), v1.id, "v3-fail-hash");
      const afterFail = await core.readVersionText({
        documentId: v1.id,
        contentHash: v1Hash,
        pageFrom: 1,
        pageTo: 1,
      });
      expect(afterFail?.pages[0]?.text).toContain("berth nine");
      expect(
        await core.readVersionText({
          documentId: v1.id,
          contentHash: "v3-fail-hash",
          pageFrom: 1,
          pageTo: 1,
        }),
      ).toBeNull();

      // 2. After V3 is cancelled/cleared via clearStaged (without explicit hash), V1's cited Page is STILL readable while V3's is removed.
      stageV3("v3-cancel-hash");
      clearStaged(db, () => new Date().toISOString(), v1.id);
      const afterCancel = await core.readVersionText({
        documentId: v1.id,
        contentHash: v1Hash,
        pageFrom: 1,
        pageTo: 1,
      });
      expect(afterCancel?.pages[0]?.text).toContain("berth nine");
      expect(
        await core.readVersionText({
          documentId: v1.id,
          contentHash: "v3-cancel-hash",
          pageFrom: 1,
          pageTo: 1,
        }),
      ).toBeNull();
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});

test("cancelling staging clears staged rows before queuing (4992996136), staged docs stay in docsWithoutPassages (4992996141), and name-only/windowed SQL fallback paths exclude staged docs (4993090718)", async () => {
  const { rankedPageSql } = await import("../../src/core/documents/searchSql");
  const { windowedPassagesBySeq } = await import("../../src/core/documents/search");
  const { passageCatalog } = await import("../../src/core/documents/searchCatalog");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "UniqueTitleToken8822.txt",
    "Ordinary body text without the title token.",
  );

  const core = startCore(dir);
  try {
    const [doc] = await addAndProcess(core, [filePath]);
    expect(doc).toBeDefined();
    if (!doc) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const seqRow = db.get<{ seq: number }>(
        "SELECT seq FROM passages WHERE document_id = ? AND deleted_at IS NULL LIMIT 1",
        [doc.id],
      );
      expect(seqRow).toBeDefined();
      if (!seqRow) return;

      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        doc.id,
      ]);

      // 4993090718: name-only match in rankedPageSql (byDocument true/false, legacy true/false) + windowedPassagesBySeq.
      for (const legacy of [false, true]) {
        for (const byDocument of [true, false]) {
          const page = rankedPageSql(db, '"uniquetitletoken8822"', 1, legacy, undefined, {
            byDocument,
            offset: 0,
            count: 10,
          });
          expect(page.hits).toHaveLength(0);
          expect(page.documents).toBe(0);
        }
      }
      expect(windowedPassagesBySeq(db, [seqRow.seq])).toEqual([]);

      // 4992996141: staged Document stays in docsWithoutPassages (unread set) while excluded from ranking.
      const cat = passageCatalog(db);
      expect(cat.docsWithoutPassages.has(doc.id)).toBe(true);
      expect(cat.firstSeqOfDoc[cat.docIndex.get(doc.id) ?? -1]).toBe(-1);

      // 4992996136: retryDocument (process()) clears staged Passages BEFORE announcing 'queued'.
      const linkedDir = await createSourceFolder();
      await writeSourceFile(linkedDir, "CancelQueued.txt", "Cancel queued staged passage.");
      const linked = await core.addLinkedFolder(linkedDir);
      await vi.waitFor(
        async () => {
          const listed = await core.listDocuments();
          expect(
            listed.some((each) => each.linkedFolderId === linked.id && each.status === "ready"),
          ).toBe(true);
        },
        { timeout: 15_000 },
      );
      const linkedDoc = (await core.listDocuments()).find(
        (each) => each.linkedFolderId === linked.id,
      );
      expect(linkedDoc).toBeDefined();
      if (!linkedDoc) return;
      await core.setLinkedFolderPaused(linked.id, true);
      db.run("UPDATE documents SET status = 'no-text', processing_version = 0 WHERE id = ?", [
        linkedDoc.id,
      ]);
      await core.retryDocument(linkedDoc.id);
      const remainingPassages = Number(
        db.get<{ n: number }>(
          "SELECT count(*) AS n FROM passages WHERE document_id = ? AND deleted_at IS NULL",
          [linkedDoc.id],
        )?.n ?? 0,
      );
      const afterRow = db.get<{ status: string; processing_version: number }>(
        "SELECT status, processing_version FROM documents WHERE id = ?",
        [linkedDoc.id],
      );
      expect(remainingPassages).toBe(0);
      expect(afterRow).toEqual({ status: "queued", processing_version: 1 });
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});

test("clearStaged runs in one transaction and retires orphan staged Pages left without Passages", async () => {
  const { clearStaged } = await import("../../src/core/documents/chunkedRecord");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const filePath = await writeSourceFile(
    folder,
    "Atomic clearStaged.txt",
    "Published version one text at berth twelve.",
  );

  const core = startCore(dir);
  try {
    const [v1] = await addAndProcess(core, [filePath]);
    expect(v1).toBeDefined();
    if (!v1?.contentHash) return;
    const v1Hash = v1.contentHash;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const at = new Date().toISOString();
      // 1. Throw between the Passages update and the Pages update: both must roll back atomically.
      db.run(
        "UPDATE passages SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [at, at, v1.id],
      );
      db.run(
        "UPDATE documents SET status = 'extracting', content_hash = 'v2-empty', processing_version = 0, updated_at = ? WHERE id = ?",
        [at, v1.id],
      );
      db.run(
        `INSERT INTO passages (id, document_id, content_hash, position, page_from, page_to, window_from, window_to, text, created_at, updated_at)
         VALUES ('p-atomic-v3', ?, 'v3-atomic-hash', 0, 1, 1, 0, 0, 'Staged V3 passage', ?, ?)`,
        [v1.id, at, at],
      );
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, text, version_at, created_at, updated_at)
         VALUES ('dp-atomic-v3', ?, 'v3-atomic-hash', 1, 'page', NULL, '[]', 'Staged V3 page', ?, ?, ?)`,
        [v1.id, at, at, at],
      );

      const origRun = StatementSync.prototype.run;
      const runSpy = vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
        this: StatementSync,
        ...args: Parameters<typeof origRun>
      ) {
        if (/UPDATE document_pages\b/i.test(this.sourceSQL)) {
          throw new Error("simulated crash between passages and document_pages updates");
        }
        return origRun.apply(this, args);
      });
      try {
        expect(() => clearStaged(db, () => new Date().toISOString(), v1.id)).toThrow(
          "simulated crash",
        );
      } finally {
        runSpy.mockRestore();
      }

      // Passages update must have rolled back and processing_version must still be 0.
      const passagesAfterThrow = Number(
        db.get<{ n: number }>(
          "SELECT count(*) AS n FROM passages WHERE document_id = ? AND content_hash = 'v3-atomic-hash' AND deleted_at IS NULL",
          [v1.id],
        )?.n ?? 0,
      );
      const pvAfterThrow = db.get<{ processing_version: number }>(
        "SELECT processing_version FROM documents WHERE id = ?",
        [v1.id],
      )?.processing_version;
      expect(passagesAfterThrow).toBe(1);
      expect(pvAfterThrow).toBe(0);

      // 2. Database already left with staged Pages ('v3-orphan-hash') and 0 staged Passages:
      //    clearStaged must retire the orphan staged Pages, clear processing_version, and preserve V1.
      db.run(
        "UPDATE passages SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [at, at, v1.id],
      );
      db.run("UPDATE document_pages SET content_hash = 'v3-orphan-hash' WHERE id = 'dp-atomic-v3'");

      clearStaged(db, () => new Date().toISOString(), v1.id);

      const pvAfterClean = db.get<{ processing_version: number }>(
        "SELECT processing_version FROM documents WHERE id = ?",
        [v1.id],
      )?.processing_version;
      expect(pvAfterClean).toBe(1);
      expect(
        await core.readVersionText({
          documentId: v1.id,
          contentHash: "v3-orphan-hash",
          pageFrom: 1,
          pageTo: 1,
        }),
      ).toBeNull();
      const v1Text = await core.readVersionText({
        documentId: v1.id,
        contentHash: v1Hash,
        pageFrom: 1,
        pageTo: 1,
      });
      expect(v1Text?.pages[0]?.text).toContain("berth twelve");
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});
