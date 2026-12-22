/**
 * Follow-up tests for #4936 (long notes: privacy on untitled titles/chips, deleted non-walled
 * chips, wide-row sheet line accuracy, duplicate-quote list anchoring, late questions after
 * 64 distinct words, and untested paths).
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { resolveClosestPlaces, searchClosestCandidates } from "../../src/core/agents/closestPlaces";
import { locatePassageInBlocks } from "../../src/core/agents/conversationFilesLocate";
import {
  copyTextOf,
  formatDocumentUnitBlocks,
} from "../../src/core/agents/conversationFilesPagedText";
import { planConversationFiles } from "../../src/core/agents/conversationFilesPlan";
import type { HeldLayout } from "../../src/core/agents/conversationFilesPublish";
import { createClosestPassages } from "../../src/core/documents/closestSearch";
import { type Cell, gridUnits, type Sheet } from "../../src/core/documents/formats/grid";
import { keywordText } from "../../src/core/documents/keywords";
import { buildPassages } from "../../src/core/documents/passages";
import { createVectorIndex } from "../../src/core/documents/vectors";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { createTempDataFolder } from "../helpers/core";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("wide-row sheet closest-place line accuracy (#4936)", () => {
  it("points at the exact line of a wide row when a Passage spans the header unit into a wide row or spans two wide rows", async () => {
    const dir = await createTempDataFolder();
    const db = openDatabase(join(dir, "db.sqlite"));
    migrate(db, migrations);
    try {
      // Build a wide sheet where header is ~260 chars and each data row is ~1,380 chars:
      // 260 + 1,380 = 1,640 > BLOCK_CHARACTERS (1,600), so gridUnits emits row 1 as a standalone
      // header Unit and rows 2..4 as wide single-row Units (header: true), while buildPassages
      // packs row 1 + row 2 into one Passage (and overlaps wide rows across Passages).
      const colCount = 65;
      const cells: Cell[] = [];
      for (let c = 0; c < colCount; c += 1) {
        cells.push({
          row: 1,
          column: c,
          value: c === 0 ? "Ship" : `C${String(c).padStart(2, "0")}`,
          numeric: false,
        });
      }
      const rowData: { row: number; vessel: string; note: string }[] = [
        { row: 2, vessel: "Osprey", note: "AnchorWindlassInspectionPass" },
        { row: 3, vessel: "Kestrel", note: "CorhavenDrydockOverloadValve310Bar" },
        { row: 4, vessel: "Fulmar", note: "SternThrusterGearboxRefitComplete" },
      ];
      for (const { row, vessel, note } of rowData) {
        for (let c = 0; c < colCount; c += 1) {
          const value =
            c === 0
              ? vessel
              : c === 40
                ? note
                : `${row}00000000000000.${String(c).padStart(4, "0")}`;
          cells.push({
            row,
            column: c,
            value,
            numeric: c !== 0 && c !== 40,
          });
        }
      }
      const sheet: Sheet = {
        name: "Fleet",
        cells,
        merges: [],
        rowCount: 4,
        columnCount: colCount,
        columnWidths: [],
      };
      const units = gridUnits([sheet], true);
      expect(units.length).toBeGreaterThanOrEqual(4);

      const copyText = copyTextOf({}, "doc-wide", units);
      const copyLines = copyText.split("\n");
      const blocks = formatDocumentUnitBlocks(units);
      const passages = buildPassages(units);

      // Verify every passage spanning into a wide row locates the exact line containing the matched term.
      const targetPassage = passages.find((p) => p.text.includes("AnchorWindlassInspectionPass"));
      expect(targetPassage).toBeDefined();
      const locatedRow2 = locatePassageInBlocks(
        blocks,
        {
          text: targetPassage?.text ?? "",
          pageFrom: targetPassage?.pageFrom ?? null,
          pageTo: targetPassage?.pageTo ?? null,
          position: targetPassage?.position,
        },
        ["anchorwindlassinspectionpass"],
      );
      expect(locatedRow2).not.toBeNull();
      expect(copyLines[(locatedRow2?.line ?? 1) - 1]).toContain("AnchorWindlassInspectionPass");

      // Also test end-to-end through searchClosestCandidates + resolveClosestPlaces.
      const docId = "doc-wide";
      const hash = "hash-wide";
      const at = "2026-05-01T00:00:00.000Z";
      db.run(
        `INSERT INTO documents (
           id, content_hash, name, kind, path, size, status, file_status, processing_version,
           embedding_model, created_at, updated_at
         ) VALUES (?, ?, ?, 'sheet', ?, 5000, 'ready', 'available', 7, NULL, ?, ?)`,
        [docId, hash, "Fleet Wide.xlsx", "/tmp/fleet.xlsx", at, at],
      );
      db.run("INSERT INTO document_names_fts (document_id, text) VALUES (?, ?)", [
        docId,
        keywordText("Fleet Wide.xlsx"),
      ]);
      for (const passage of passages) {
        const inserted = db.get<{ seq: number }>(
          `INSERT INTO passages (
             id, document_id, content_hash, position, page_from, page_to,
             window_from, window_to, text, embedding, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) RETURNING seq`,
          [
            randomUUID(),
            docId,
            hash,
            passage.position,
            passage.pageFrom,
            passage.pageTo,
            passage.windowFrom,
            passage.windowTo,
            passage.text,
            at,
            at,
          ],
        );
        if (inserted) {
          db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [
            BigInt(inserted.seq),
            keywordText(passage.text),
          ]);
        }
      }
      const vectors = createVectorIndex(db, { id: "none" });
      const searchDocs = createClosestPassages({
        db,
        searchScope: (ids) => (ids ? [...ids] : undefined),
        vectors,
        queryVector: async () => null,
        state: () => ({ model: { id: "none", isLocal: () => false }, closed: false }),
      });
      const reach = {
        documentIds: new Set([docId]),
        mindIds: new Set<string>(),
        folderIds: new Set<string>(),
        nothingShared: false,
        notSharedCount: 0,
      };
      const plan = planConversationFiles({
        documents: [
          {
            id: docId,
            name: "Fleet Wide.xlsx",
            folderId: null,
            kind: "sheet",
            size: 5000,
            contentHash: hash,
            contentKey: `${hash}:v1`,
          },
        ],
        unreadyDocuments: [],
        notes: [],
        folders: [],
        notSharedCount: 0,
        nothingShared: false,
      });
      const layout: HeldLayout = {
        plan,
        libraryDir: "library",
        roots: [],
        pairingId: "p1",
        mindId: "ask-note",
        scope: undefined,
        usedAt: undefined,
        bindings: new Map(),
        earlier: new Set(),
      };

      for (const { vessel, note } of rowData) {
        const snap = await searchClosestCandidates(
          { query: `What is the status for ${vessel} ${note}?`, mindId: "ask-note", reach },
          { searchDocuments: searchDocs },
        );
        const resolved = resolveClosestPlaces(snap, layout, reach, {
          readUnits: () => units,
          currentDocumentHash: () => hash,
          readNoteCopy: () => ({ text: "", blockRanges: new Map() }),
        });
        expect(resolved.places.length).toBeGreaterThan(0);
        const top = resolved.places[0];
        expect(top).toBeDefined();
        expect(copyLines[(top?.line ?? 1) - 1]).toContain(note);
      }
    } finally {
      db.close();
    }
  });
});
