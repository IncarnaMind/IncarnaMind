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
