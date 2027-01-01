import { describe, expect, test, vi } from "vitest";
import { cachedLivePassage, cachedPageTexts } from "../../src/core/documents/readCache";
import { migrate, openDatabase } from "../../src/core/storage";

describe("document read cache", () => {
  // protects=cachedPageTexts and cachedLivePassage reuse identical reads while documents and pages are unchanged and invalidate immediately when either table changes; fails_when=stale page or passage text is returned after a Document updates
  test("caches livePassage and pageTexts and invalidates on document or page writes", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    try {
      const at = "2026-01-01T00:00:00.000Z";
      db.run(
        `INSERT INTO documents (id, name, path, kind, size, content_hash, status, processing_version, created_at, updated_at)
         VALUES (?, ?, ?, 'pdf', 128, ?, 'ready', 1, ?, ?)`,
        ["doc-1", "Report.pdf", "/tmp/report.pdf", "hash-1", at, at],
      );
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, text, kind, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, 'text', ?, ?)`,
        ["dp-1", "doc-1", "hash-1", "First version text.", at, at],
      );

      const computePassage = vi.fn(() => ({ text: "p1" }));
      expect(cachedLivePassage(db, "p1", computePassage)).toEqual({ text: "p1" });
      expect(cachedLivePassage(db, "p1", computePassage)).toEqual({ text: "p1" });
      expect(computePassage).toHaveBeenCalledTimes(1);

      db.run("UPDATE documents SET name = ? WHERE id = ?", ["Report v2.pdf", "doc-1"]);
      expect(cachedLivePassage(db, "p1", computePassage)).toEqual({ text: "p1" });
      expect(computePassage).toHaveBeenCalledTimes(2);

      const mapRow = vi.fn((row: { page: number; text: string }) => `${row.page}:${row.text}`);
      expect(cachedPageTexts(db, "doc-1", "hash-1", 1, 1, mapRow)).toEqual([
        "1:First version text.",
      ]);
      expect(cachedPageTexts(db, "doc-1", "hash-1", 1, 1, mapRow)).toEqual([
        "1:First version text.",
      ]);
      expect(mapRow).toHaveBeenCalledTimes(1);

      db.run("UPDATE document_pages SET text = ? WHERE id = ?", ["Updated page text.", "dp-1"]);
      expect(cachedPageTexts(db, "doc-1", "hash-1", 1, 1, mapRow)).toEqual([
        "1:Updated page text.",
      ]);
      expect(mapRow).toHaveBeenCalledTimes(2);

      // A rolled-back transaction that mutated document_pages rewinds the temp counter; rollbacks() still invalidates.
      expect(() =>
        db.transaction(() => {
          db.run("UPDATE document_pages SET text = ? WHERE id = ?", ["Rolled back text.", "dp-1"]);
          expect(cachedPageTexts(db, "doc-1", "hash-1", 1, 1, mapRow)).toEqual([
            "1:Rolled back text.",
          ]);
          throw new Error("abort");
        }),
      ).toThrow("abort");
      expect(cachedPageTexts(db, "doc-1", "hash-1", 1, 1, mapRow)).toEqual([
        "1:Updated page text.",
      ]);
      expect(mapRow).toHaveBeenCalledTimes(4);
    } finally {
      db.close();
    }
  });
});
