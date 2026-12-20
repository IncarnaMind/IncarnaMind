/**
 * Rollback safety for column-aware sheet cited pages (#3963):
 *
 * Applies the exact v0.1.0-alpha.9 cleanup (`collector`, `sweep`) and worker (`waiting`) rules to
 * a store written by this branch. An older build must leave column-aware saved pages, their image
 * files and their retained versions untouched, must never complete a pending column-aware row with
 * a legacy left-hand crop, and rows written by the old build must keep working in the new one.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { CapturePage, Core, DrawnPage, MarkedCitation } from "../../src/core";
import { CITED_PAGES_FOLDER } from "../../src/core/citedPages";
import { createVersionRetention } from "../../src/core/documents/retention";
import { DataFromNewerVersionError } from "../../src/core/errors";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { parseLocation } from "../../src/shared/locations";

const DB_FILE = "incarnamind.db";

import { answerEnded, citingModel } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { xlsxPackage } from "../helpers/office";
import { transcribingCore } from "../helpers/transcription";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const cell = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

const WIDE_WORKBOOK = xlsxPackage({
  sheets: [
    {
      name: "Ledger",
      xml:
        "<sheetData>" +
        `<row r="1">${cell("A1", "Item")}${cell("C1", "Control")}${cell("BZ1", "Ballast")}</row>` +
        `<row r="2">${cell("A2", "Kestrel")}${cell("C2", "Osprey")}${cell("BZ2", "Ballast: twelve barges")}</row>` +
        "</sheetData>",
    },
  ],
});

interface Alpha9Row {
  id: string;
  document_id: string;
  content_hash: string;
  page_from: number;
  page_to: number;
  area: string;
  image_type: string | null;
  tries: number;
}

/** Exact v0.1.0-alpha.9 `areaOf` (drops `columns` on `rows` Locations). */
function alpha9AreaOf(location: unknown): string | null {
  const parsed = parseLocation(location);
  if (
    !parsed ||
    parsed.kind === "screen" ||
    parsed.kind === "properties" ||
    parsed.kind === "library"
  )
    return null;
  return JSON.stringify(
    parsed.kind === "rows"
      ? { kind: "rows", sheet: parsed.sheet, from: parsed.from, to: parsed.to }
      : { kind: parsed.kind },
  );
}

/** Exact v0.1.0-alpha.9 `collector()` + `sweep()` rules run against `dataDir`. */
function runAlpha9Cleanup(
  dataDir: string,
  citations: readonly MarkedCitation[],
): { deletedRowIds: string[]; sweptFiles: string[] } {
  const db = openDatabase(join(dataDir, DB_FILE));
  try {
    const now = () => "2026-12-20T10:00:00.000Z";
    const retention = createVersionRetention(db, now);
    const rows = db.all<Alpha9Row>(
      "SELECT id, document_id, content_hash, page_from, page_to, area, image_type, tries FROM cited_pages WHERE deleted_at IS NULL",
    );
    const kept = new Set<string>();
    for (const citation of citations) {
      const area = alpha9AreaOf(citation.location);
      for (const row of rows) {
        if (row.document_id !== citation.documentId) continue;
        if (citation.contentHash && row.content_hash !== citation.contentHash) continue;
        if (area !== null && row.area !== area) continue;
        if (row.page_from === citation.pageFrom && row.page_to === citation.pageTo) {
          kept.add(row.id);
        }
      }
    }
    const gone = rows.filter((row) => !kept.has(row.id));
    if (gone.length > 0) {
      const at = now();
      db.transaction(() => {
        for (const row of gone) {
          db.run("UPDATE cited_pages SET deleted_at = ?, updated_at = ? WHERE id = ?", [
            at,
            at,
            row.id,
          ]);
          retention.release("saved-page", row.id);
        }
      });
    }
    const folder = join(dataDir, CITED_PAGES_FOLDER);
    const sweptFiles: string[] = [];
    if (existsSync(folder)) {
      const named = new Set<string>();
      for (const row of db.all<{ id: string; image_type: string | null }>(
        "SELECT id, image_type FROM cited_pages WHERE deleted_at IS NULL AND image_type IS NOT NULL",
      )) {
        const ext =
          row.image_type === "image/png" ? "png" : row.image_type === "image/jpeg" ? "jpg" : null;
        if (ext) named.add(`${row.id}.${ext}`);
      }
      for (const name of readdirSync(folder)) {
        if (named.has(name)) continue;
        rmSync(join(folder, name), { force: true });
        sweptFiles.push(name);
      }
    }
    return { deletedRowIds: gone.map((row) => row.id), sweptFiles };
  } finally {
    db.close();
  }
}

/** Exact v0.1.0-alpha.9 `waiting()` worker query against `dataDir`. */
function alpha9WaitingRows(dataDir: string): Alpha9Row[] {
  const db = openDatabase(join(dataDir, DB_FILE));
  try {
    return db.all<Alpha9Row>(
      `SELECT id, document_id, content_hash, page_from, page_to, area, image_type, tries
       FROM cited_pages
       WHERE deleted_at IS NULL AND image_type IS NULL AND tries < 3
       ORDER BY created_at, rowid`,
    );
  } finally {
    db.close();
  }
}

function fakeCapture(options: { hold?: boolean } = {}) {
  const asked: Parameters<CapturePage>[0][] = [];
  let releaseGate!: () => void;
  const gate = options.hold ? new Promise<void>((resolve) => (releaseGate = resolve)) : null;
  const capturePage: CapturePage = async (request) => {
    asked.push(request);
    if (gate) await gate;
    return {
      data: PNG,
      type: "image/png",
      width: 680,
      height: 88,
      text: [{ text: "Ballast: twelve barges", box: { x: 10, y: 10, width: 200, height: 18 } }],
    };
  };
  return { capturePage, asked, release: () => releaseGate?.() };
}

async function citeInCall(capturePage: CapturePage) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const filePath = await writeSourceFile(sources, "Wide.xlsx", WIDE_WORKBOOK);
  const model = citingModel({
    query: "Ballast twelve barges",
    records: (passages) => [
      { marker: 1, passage: passages[0]?.id ?? "none", quote: "Ballast: twelve barges" },
    ],
    answer: "Ballast covers twelve barges [^1].",
  });
  const { core } = await transcribingCore(dataDir, { model, adapters: { capturePage } });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc?.contentHash) throw new Error("Missing workbook.");
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  const result = await core.askMeetingQuestion({
    meetingId: meeting.id,
    text: "What does column BZ say?",
  });
  if (!result.asked) throw new Error("Not asked.");
  expect((await answerEnded(core, result.answerId)).event).toBe("finished");
  await core.stopMeeting(meeting.id);
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((m) => m.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  const [cited] = answer.citations;
  if (!cited) throw new Error("Nothing was cited.");
  return { core, dataDir, doc, cited };
}

async function waitForSaved(core: Core, citation: MarkedCitation) {
  let saved: DrawnPage | null = null;
  await vi.waitFor(async () => {
    saved = await core.citedPageImage(citation);
    expect(saved).not.toBeNull();
  });
  return saved as unknown as DrawnPage;
}

describe("column-aware cited pages survive rollback to v0.1.0-alpha.9 (#3963)", {
  timeout: 60_000,
}, () => {
  test("alpha.9 cleanup leaves column-aware rows, files and retained versions intact across rollback", async () => {
    const viewer = fakeCapture();
    const { core, dataDir, cited } = await citeInCall(viewer.capturePage);
    expect(cited.check).toBe("found");
    expect(cited.location).toEqual({
      kind: "rows",
      sheet: "Ledger",
      from: 2,
      to: 2,
      columns: { from: 77, to: 77 },
    });
    const saved = await waitForSaved(core, cited);
    expect(saved.data).toEqual(PNG);
    core.close();

    // First layer: alpha.9 migrate() refuses the upgraded schema outright.
    const db = openDatabase(join(dataDir, DB_FILE));
    try {
      expect(() =>
        migrate(
          db,
          migrations.filter((m) => m.version <= 196),
        ),
      ).toThrow(DataFromNewerVersionError);
    } finally {
      db.close();
    }

    // Second layer: even if alpha.9's collector + sweep run directly with only the column-aware
    // Citation (no checkpoint), zero rows are deleted, zero files are swept, and retention stays.
    const cleanup = runAlpha9Cleanup(dataDir, [cited]);
    expect(cleanup.deletedRowIds).toEqual([]);
    expect(cleanup.sweptFiles).toEqual([]);

    const checkDb = openDatabase(join(dataDir, DB_FILE));
    try {
      const retained = checkDb.all<{ owner_id: string }>(
        "SELECT owner_id FROM retained_versions WHERE kind = 'saved-page' AND deleted_at IS NULL",
      );
      expect(retained).toHaveLength(1);
      const sliceRows = checkDb.all<{ id: string; image_type: string | null }>(
        "SELECT id, image_type FROM cited_page_slices WHERE deleted_at IS NULL",
      );
      expect(sliceRows).toHaveLength(1);
      expect(sliceRows[0]?.image_type).toBe("image/png");
    } finally {
      checkDb.close();
    }

    // Going forward again: the saved column-aware page still loads intact.
    const reopened = startCore(dataDir, { capturePage: viewer.capturePage });
    try {
      const afterBz = await reopened.citedPageImage(cited);
      expect(afterBz?.data).toEqual(PNG);
    } finally {
      reopened.close();
    }
  });

  test("alpha.9 capture worker never selects or completes a pending column-aware row", async () => {
    const held = fakeCapture({ hold: true });
    const { core, dataDir, cited } = await citeInCall(held.capturePage);
    await vi.waitFor(() => expect(held.asked).toHaveLength(1));
    core.close();
    held.release();

    // Exact v0.1.0-alpha.9 worker query must NOT see the pending column-aware row.
    expect(alpha9WaitingRows(dataDir)).toEqual([]);

    // Reopen on this build: the pending row is completed with the exact column-aware area.
    const resumed = fakeCapture();
    const reopened = startCore(dataDir, { capturePage: resumed.capturePage });
    try {
      const saved = await waitForSaved(reopened, cited);
      expect(saved.data).toEqual(PNG);
      expect(resumed.asked[0]?.area).toEqual({
        kind: "rows",
        sheet: "Ledger",
        from: 2,
        to: 2,
        columns: { from: 77, to: 77 },
      });
    } finally {
      reopened.close();
    }
  });

  test("legacy row-only cited_pages rows written by alpha.9 keep working in this build", async () => {
    const viewer = fakeCapture();
    const { core, dataDir, doc, cited } = await citeInCall(viewer.capturePage);
    await waitForSaved(core, cited);
    core.close();

    // Seed a legacy row-only saved page in cited_pages + Cited pages/ plus a checkpoint keeping it.
    const legacyId = randomUUID();
    const legacyLocation = { kind: "rows" as const, sheet: "Ledger", from: 2, to: 2 };
    const at = "2026-10-01T00:00:00.000Z";
    const legacyPng = new Uint8Array([137, 80, 78, 71, 9, 9, 9, 9]);
    const db = openDatabase(join(dataDir, DB_FILE));
    try {
      db.run(
        `INSERT INTO cited_pages (id, document_id, content_hash, page_from, page_to, area,
             image_type, width, height, text, tries, saved_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'image/png', 1000, 40, '[]', 0, ?, ?, ?)`,
        [
          legacyId,
          doc.id,
          doc.contentHash,
          cited.pageFrom,
          cited.pageTo,
          JSON.stringify(legacyLocation),
          at,
          at,
          at,
        ],
      );
      const retention = createVersionRetention(db, () => at);
      retention.retain("checkpoint", "cp-legacy", [
        {
          documentId: doc.id,
          contentHash: doc.contentHash,
          pageFrom: cited.pageFrom,
          pageTo: cited.pageTo,
        },
      ]);
    } finally {
      db.close();
    }
    await mkdir(join(dataDir, CITED_PAGES_FOLDER), { recursive: true });
    await writeFile(join(dataDir, CITED_PAGES_FOLDER, `${legacyId}.png`), legacyPng);

    // Reopen on this build: both the legacy row-only page and the new column-aware page serve cleanly.
    const reopened = startCore(dataDir, { capturePage: viewer.capturePage });
    try {
      const afterLegacy = await reopened.citedPageImage({ ...cited, location: legacyLocation });
      expect(afterLegacy?.data).toEqual(legacyPng);
      const afterBz = await reopened.citedPageImage(cited);
      expect(afterBz?.data).toEqual(PNG);
    } finally {
      reopened.close();
    }
  });
});
