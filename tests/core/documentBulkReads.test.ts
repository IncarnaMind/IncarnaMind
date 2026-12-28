import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { LIBRARY_FACTS } from "../../src/shared/libraryFacts";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";
import { seedDocumentTag, seedTag } from "../helpers/tags";
import { transcribingCore, until } from "../helpers/transcription";

const NOW = "2026-12-15T09:00:00.000Z";
const OLDER = "2026-12-14T09:00:00.000Z";

const text = (value: string, ...marks: { type: string; attrs?: object }[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks } : {}),
});
const paragraph = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content,
});

// Flush the Mind index's start-up walk (`setTimeout(walk, 0)`) and 500 ms quiet-time read before
// counting SQL statements, so background indexing never lands inside a counted window (#1741).
async function settleMindIndex(core: Pick<Core, "searchMinds">): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await core.searchMinds("Harbour");
}

// Keep `startCore`'s 300 ms Linked-folder unavailable-file retry interval out of counted windows.
const QUIET_LINKED_FOLDERS = { retryMs: 60_000 } as const;

async function countStatements<T>(
  run: () => Promise<T>,
): Promise<{ result: T; statements: number }> {
  const spyGet = vi.spyOn(StatementSync.prototype, "get");
  const spyAll = vi.spyOn(StatementSync.prototype, "all");
  const spyRun = vi.spyOn(StatementSync.prototype, "run");
  try {
    const result = await run();
    return {
      result,
      statements: spyGet.mock.calls.length + spyAll.mock.calls.length + spyRun.mock.calls.length,
    };
  } finally {
    spyGet.mockRestore();
    spyAll.mockRestore();
    spyRun.mockRestore();
  }
}

function insertBulkDocuments(
  dataDir: string,
  count: number,
  folderId: string | null,
  status: "ready" | "queued" = "ready",
  startIndex = 0,
): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.transaction(() => {
      for (let i = startIndex; i < startIndex + count; i++) {
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, status, path,
             linked_folder_id, folder_id, source_kind, relative_path, file_status, file_mtime_ms,
             created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 100, ?, ?, NULL, ?, 'data-folder', ?, 'available', 0, ?, ?)`,
          [
            `bulk-doc-${i}`,
            `bulk-hash-${i}`,
            `Bulk ${i}.md`,
            status,
            `/bulk/${i}.md`,
            folderId,
            `bulk/${i}.md`,
            NOW,
            NOW,
          ],
        );
      }
    });
  } finally {
    db.close();
  }
}

describe("bulk Document side-table reads and check-record scale (#4411, #462)", () => {
  test("listDocuments returns Documents deep-equal to single-row getDocument across all side tables and runs constant SQL statements", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const core = startCore(dataDir, {
      now: () => new Date(NOW),
      linkedFolders: QUIET_LINKED_FOLDERS,
    });
    try {
      const folder = await core.createLibraryGroup({ name: "Research", description: "" });
      const paths = await Promise.all([
        writeSourceFile(src, "Tagged.md", "# Tagged\n\nBody one."),
        writeSourceFile(src, "FoundNull.md", "# FoundNull\n\nBody two."),
        writeSourceFile(src, "Imported.md", "# Imported\n\nBody three."),
        writeSourceFile(src, "Handed.md", "# Handed\n\nBody four."),
        writeSourceFile(src, "Plain.md", "# Plain\n\nBody five."),
      ]);
      const docs = await addAndProcess(core, paths);
      const [taggedDoc, foundNullDoc, importedDoc, handedDoc, plainDoc] = docs;
      if (!taggedDoc || !foundNullDoc || !importedDoc || !handedDoc || !plainDoc) {
        throw new Error("Expected five processed Documents");
      }
      await core.assignDocumentGroup(taggedDoc.id, folder.id);
      await core.assignDocumentGroup(importedDoc.id, folder.id);

      const tagB = seedTag(dataDir, { name: "Beta" });
      const tagA = seedTag(dataDir, { name: "Alpha" });
      const tagDeleted = seedTag(dataDir, { name: "DeletedTag", deletedAt: NOW });
      seedDocumentTag(dataDir, taggedDoc.id, tagB.id);
      seedDocumentTag(dataDir, taggedDoc.id, tagA.id);
      seedDocumentTag(dataDir, taggedDoc.id, tagDeleted.id, { deletedAt: NOW });
      seedDocumentTag(dataDir, importedDoc.id, tagA.id);

      const importedMindOlder = await core.createMind({ title: "Older Import" });
      const importedMindNewer = await core.createMind({ title: "Newer Import" });
      const importedMindDeleted = await core.createMind({ title: "Deleted Import" });
      await core.deleteMind(importedMindDeleted.id);

      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        // Reference record (live update + soft-deleted)
        db.run(
          `UPDATE reference_records SET fields = ?, looked_up_at = ?, updated_at = ?
           WHERE document_id = ? AND deleted_at IS NULL`,
          [
            JSON.stringify({
              title: { value: "Tidal Almanac", source: "user" },
              year: { value: 2025, source: "file" },
            }),
            NOW,
            NOW,
            taggedDoc.id,
          ],
        );
        db.run(
          `UPDATE reference_records SET deleted_at = ?, updated_at = ?
           WHERE document_id = ? AND deleted_at IS NULL`,
          [NOW, NOW, plainDoc.id],
        );

        // Found sources: one with fetched_at, one with fetched_at IS NULL
        db.run(
          `INSERT INTO found_sources (id, document_id, provider, provider_name, work_key, address, licence, version, version_date, fetched_at, created_at, updated_at)
           VALUES (?, ?, 'openalex', 'OpenAlex', 'W1', 'https://example.org/paper', 'cc-by', 'published', '2025-01-01', ?, ?, ?)`,
          [randomUUID(), taggedDoc.id, NOW, NOW, NOW],
        );
        db.run(
          `INSERT INTO found_sources (id, document_id, provider, provider_name, work_key, address, licence, version, version_date, fetched_at, created_at, updated_at)
           VALUES (?, ?, 'openalex', 'OpenAlex', 'W2', 'https://example.org/unfetched', NULL, NULL, NULL, NULL, ?, ?)`,
          [randomUUID(), foundNullDoc.id, OLDER, OLDER],
        );

        // Word packages (older, newer, and a deleted Mind that must be ignored)
        db.run(
          `INSERT INTO word_packages (id, mind_id, document_id, sha256, file_name, size, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'a.docx', 100, ?, ?)`,
          [
            randomUUID(),
            importedMindOlder.id,
            importedDoc.id,
            importedDoc.contentHash,
            OLDER,
            OLDER,
          ],
        );
        db.run(
          `INSERT INTO word_packages (id, mind_id, document_id, sha256, file_name, size, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'b.docx', 100, ?, ?)`,
          [randomUUID(), importedMindNewer.id, importedDoc.id, importedDoc.contentHash, NOW, NOW],
        );
        db.run(
          `INSERT INTO word_packages (id, mind_id, document_id, sha256, file_name, size, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'c.docx', 100, '2026-12-16T09:00:00.000Z', '2026-12-16T09:00:00.000Z')`,
          [randomUUID(), importedMindDeleted.id, importedDoc.id, importedDoc.contentHash],
        );

        // Handed-by rows (earliest live row wins; soft-deleted earlier row is ignored)
        db.run(
          `INSERT INTO agent_files (id, title, kind, path, pairing_id, agent, document_id, created_at, updated_at, deleted_at)
           VALUES (?, 'Deleted', 'docx', '/tmp/d.docx', 'p0', 'DeletedAI', ?, '2026-12-13T09:00:00.000Z', '2026-12-13T09:00:00.000Z', ?)`,
          [randomUUID(), handedDoc.id, NOW],
        );
        db.run(
          `INSERT INTO agent_files (id, title, kind, path, pairing_id, agent, document_id, created_at, updated_at)
           VALUES (?, 'First', 'docx', '/tmp/f.docx', 'p1', 'Claude Code', ?, ?, ?)`,
          [randomUUID(), handedDoc.id, OLDER, OLDER],
        );
        db.run(
          `INSERT INTO agent_files (id, title, kind, path, pairing_id, agent, document_id, created_at, updated_at)
           VALUES (?, 'Later', 'docx', '/tmp/l.docx', 'p2', 'Codex', ?, ?, ?)`,
          [randomUUID(), handedDoc.id, NOW, NOW],
        );

        // Web Document with two versions in web_pages
        const webId = "web-doc-1";
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, status, path,
             linked_folder_id, folder_id, source_kind, relative_path, file_status, file_mtime_ms,
             created_at, updated_at)
           VALUES (?, 'web-hash-2', 'Harbour Guide', 'web', 512, 'ready', '/web/harbour.html',
             NULL, ?, 'data-folder', 'web/harbour.html', 'available', 0, ?, ?)`,
          [webId, folder.id, NOW, NOW],
        );
        db.run(
          `INSERT INTO web_pages (id, document_id, content_hash, address, site_name, author, published, fetched_at, pictures_left_out, origin, created_at, updated_at)
           VALUES (?, ?, 'web-hash-1', 'https://harbour.example/v1', 'Harbour', 'A. Smith', '2025-01-01', ?, 0, 'user', ?, ?)`,
          [randomUUID(), webId, OLDER, OLDER, OLDER],
        );
        db.run(
          `INSERT INTO web_pages (id, document_id, content_hash, address, site_name, author, published, fetched_at, pictures_left_out, origin, created_at, updated_at)
           VALUES (?, ?, 'web-hash-2', 'https://harbour.example/v2', 'Harbour', 'A. Smith', '2025-02-01', ?, 1, 'user', ?, ?)`,
          [randomUUID(), webId, NOW, NOW, NOW],
        );
      } finally {
        db.close();
      }

      // Full list and filtered list must match single-row toDocument deep-equally.
      const listed = await core.listDocuments();
      expect(listed.length).toBe(6);
      for (const each of listed) {
        expect(each).toEqual(await core.setNotCited(each.id, each.notCited));
      }
      const listedTagged = listed.find((d) => d.id === taggedDoc.id);
      expect(listedTagged?.tags.map((t) => t.tagId)).toEqual([tagA.id, tagB.id]);
      expect(listedTagged?.reference?.fields.title).toBe("Tidal Almanac");
      expect(listedTagged?.found?.provider.id).toBe("openalex");
      expect(listed.find((d) => d.id === foundNullDoc.id)?.found).toBeNull();
      expect(listed.find((d) => d.id === importedDoc.id)?.importedAs).toBe(importedMindNewer.id);
      expect(listed.find((d) => d.id === handedDoc.id)?.handedBy).toBe("Claude Code");
      expect(listed.find((d) => d.id === "web-doc-1")?.web?.address).toBe(
        "https://harbour.example/v2",
      );
      expect(listed.find((d) => d.id === "web-doc-1")?.web?.versions).toHaveLength(2);

      const filtered = await core.listDocuments({ tagId: tagA.id });
      expect(filtered.length).toBe(2);
      for (const each of filtered) {
        expect(each).toEqual(await core.setNotCited(each.id, each.notCited));
      }

      // Counted statements: listDocuments runs the same SQL count at 6, 56, 501, and 2,000 Documents
      // (both below and above the 500-Document switch to whole-table side-table scans).
      await settleMindIndex(core);
      const at6 = await countStatements(() => core.listDocuments());
      insertBulkDocuments(dataDir, 50, null, "ready", 0);
      const at56 = await countStatements(() => core.listDocuments());
      expect(at56.result.length).toBe(56);
      expect(at56.statements).toBe(at6.statements);

      insertBulkDocuments(dataDir, 445, null, "ready", 50);
      const at501 = await countStatements(() => core.listDocuments());
      expect(at501.result.length).toBe(501);
      expect(at501.statements).toBe(at6.statements);

      insertBulkDocuments(dataDir, 1_499, null, "ready", 495);
      const at2000 = await countStatements(() => core.listDocuments());
      expect(at2000.result.length).toBe(2_000);
      expect(at2000.statements).toBe(at6.statements);
    } finally {
      core.close();
    }
  });

  test("saveCheckRecord runs constant SQL statements and writes byte-for-byte identical PDF HTML and CSV at 15,000 extra Documents (#4411)", async () => {
    const dataDir = await createTempDataFolder();
    const out1 = await createSourceFolder();
    const out2 = await createSourceFolder();
    const src = await createSourceFolder();
    const printer = fakePrinter();
    const core = startCore(dataDir, {
      printer: printer.printer,
      now: () => new Date(NOW),
      linkedFolders: QUIET_LINKED_FOLDERS,
    });
    try {
      const file = await writeSourceFile(
        src,
        "Tides.md",
        "# Tides\n\nHarbour records show 100 sailings.",
      );
      const [tides] = await addAndProcess(core, [file]);
      if (!tides) throw new Error("Expected tides");
      const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const localModel = { providerId: local.id, modelId: "local-model" };
      const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
      await core.assignDocumentGroup(tides.id, openFolder.id);
      await core.createLibraryGroup({ name: "Private Folder", description: "", keepInside: true });

      // Add a cited web Document so web_pages loading is exercised too.
      const webId = "web-cited-1";
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, status, path,
             linked_folder_id, folder_id, source_kind, relative_path, file_status, file_mtime_ms,
             created_at, updated_at)
           VALUES (?, 'web-cited-hash', 'Port Notice', 'web', 300, 'ready', '/web/port.html',
             NULL, ?, 'data-folder', 'web/port.html', 'available', 0, ?, ?)`,
          [webId, openFolder.id, NOW, NOW],
        );
        db.run(
          `INSERT INTO web_pages (id, document_id, content_hash, address, site_name, author, published, fetched_at, pictures_left_out, origin, created_at, updated_at)
           VALUES (?, ?, 'web-cited-hash', 'https://port.example/notice', 'Port', NULL, NULL, ?, 0, 'user', ?, ?)`,
          [randomUUID(), webId, NOW, NOW, NOW],
        );
      } finally {
        db.close();
      }

      const mind = await core.createMind({ title: "Harbour Check", folderId: openFolder.id });
      const client = await connectToMind(core, mind.id);
      const paragraphs: JSONContent[] = [
        paragraph(
          randomUUID(),
          text("Port authority notice confirms 42 berths.", {
            type: "claimCheck",
            attrs: {
              id: randomUUID(),
              state: "supported",
              checkedText: "Port authority notice confirms 42 berths.",
              checkedAt: NOW,
              model: localModel,
              scope: { folderId: openFolder.id, widened: false },
              versions: [{ documentId: webId, contentHash: "web-cited-hash" }],
              evidence: {
                documentId: webId,
                documentName: "Port Notice",
                contentHash: "web-cited-hash",
                quote: "42 berths remain open.",
              },
            },
          }),
          {
            type: "citation",
            attrs: {
              documentId: webId,
              documentName: "Port Notice",
              contentHash: "web-cited-hash",
              quote: "42 berths remain open.",
              check: "found",
            },
          },
        ),
        ...Array.from({ length: 49 }, (_, i) => {
          const sentence = `Harbour sentence ${i + 1} reports ${100 + i} sailings.`;
          return paragraph(
            randomUUID(),
            text(sentence, {
              type: "claimCheck",
              attrs: {
                id: randomUUID(),
                state: "contradicted",
                checkedText: sentence,
                checkedAt: NOW,
                model: localModel,
                scope: { folderId: openFolder.id, widened: false },
                says: `Tides says ${200 + i} sailings.`,
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
            }),
          );
        }),
      ];
      writeMind(client, paragraphs);
      await client.settled();
      await settleMindIndex(core);

      await core.setOutputLocation(out1);
      const before = await countStatements(() => core.saveCheckRecord(mind.id));
      expect(before.result.status).toBe("saved");
      if (before.result.status !== "saved") throw new Error("Expected saved");
      const printedBefore = printer.printed.at(-1);
      const csvBefore = await readFile(before.result.file.path.replace(/\.pdf$/, ".csv"), "utf8");

      insertBulkDocuments(dataDir, 15_000, openFolder.id);

      await core.setOutputLocation(out2);
      const after = await countStatements(() => core.saveCheckRecord(mind.id));
      expect(after.result.status).toBe("saved");
      if (after.result.status !== "saved") throw new Error("Expected saved");
      const printedAfter = printer.printed.at(-1);
      const csvAfter = await readFile(after.result.file.path.replace(/\.pdf$/, ".csv"), "utf8");

      expect(after.statements).toBeLessThanOrEqual(before.statements + 5);
      expect(printedBefore?.body).toContain("https://port.example/notice");
      expect(printedAfter).toEqual(printedBefore);
      expect(csvAfter).toBe(csvBefore);
      expect(csvAfter).toContain("https://port.example/notice");
    } finally {
      core.close();
    }
  });

  test("lazy libraryVersion still detects stale LIBRARY_FACTS marks when saving a check record", async () => {
    const dataDir = await createTempDataFolder();
    const out = await createSourceFolder();
    const src = await createSourceFolder();
    const printer = fakePrinter();
    const core = startCore(dataDir, {
      printer: printer.printer,
      now: () => new Date(NOW),
      linkedFolders: QUIET_LINKED_FOLDERS,
    });
    try {
      const file = await writeSourceFile(src, "One.md", "# One\n\nSingle file.");
      await addAndProcess(core, [file]);
      const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const mind = await core.createMind({ title: "Library Claim" });
      const client = await connectToMind(core, mind.id);
      const sentence = "There is one Document in the Library.";
      writeMind(client, [
        paragraph(
          randomUUID(),
          text(sentence, {
            type: "claimCheck",
            attrs: {
              id: randomUUID(),
              state: "supported",
              checkedText: sentence,
              checkedAt: NOW,
              model: { providerId: local.id, modelId: "local-model" },
              versions: [{ documentId: LIBRARY_FACTS, contentHash: "stale-library-version" }],
            },
          }),
        ),
      ]);
      await client.settled();
      await core.setOutputLocation(out);
      const saved = await core.saveCheckRecord(mind.id);
      expect(saved.status).toBe("saved");
      if (saved.status !== "saved") throw new Error("Expected saved");
      const csv = await readFile(saved.file.path.replace(/\.pdf$/, ".csv"), "utf8");
      expect(csv).toContain("Changed since checked");
    } finally {
      core.close();
    }
  });

  test("migration 191 indexes documents.own_file_folder_id and agent_files.document_id", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    core.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const ownPlan = db
        .all<{ detail: string }>(
          "EXPLAIN QUERY PLAN SELECT id FROM documents WHERE deleted_at IS NULL AND own_file_folder_id IN (?, ?)",
          ["f1", "f2"],
        )
        .map((row) => row.detail)
        .join(" | ");
      const agentPlan = db
        .all<{ detail: string }>(
          "EXPLAIN QUERY PLAN SELECT agent FROM agent_files WHERE document_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid LIMIT 1",
          ["d1"],
        )
        .map((row) => row.detail)
        .join(" | ");
      expect(ownPlan).toContain("documents_by_own_file_folder");
      expect(agentPlan).toContain("agent_files_by_document");
    } finally {
      db.close();
    }
  });

  test("live-call help executes constant SQL statements with 200 queued Documents as with 0 (#462)", async () => {
    const measureHelpStatements = async (queuedDocs: number) => {
      const models = scriptedModels(
        scriptedModel(() => ({ text: "★ Noted.\n→ answers directly" })),
      );
      const dataDir = await createTempDataFolder();
      const { core, record } = await transcribingCore(dataDir, {
        createChatModel: models.createChatModel,
        linkedFolders: QUIET_LINKED_FOLDERS,
        engine: {
          lines: ["First line about renewal.", "Second line about renewal.", "Third line."],
          theirLines: ["Reply one about costs.", "Reply two about costs.", "Reply three."],
        },
      });
      try {
        await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
        const meeting = await core.createMeeting();
        await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        record(3_000, ["microphone"]);
        const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
        await waitForProcessing(core, [first.documentId as string]);
        if (queuedDocs > 0) insertBulkDocuments(dataDir, queuedDocs, null, "queued");

        record(1_000, ["system", "microphone"]);
        await settleMindIndex(core);
        return await countStatements(async () => {
          const r = await core.askMeetingHelp({ meetingId: meeting.id, kind: "answer" });
          expect(r.asked).toBe(true);
          if (r.asked) await answerEnded(core, r.answerId);
        });
      } finally {
        core.close();
      }
    };

    const zero = await measureHelpStatements(0);
    const twoHundred = await measureHelpStatements(200);
    expect(twoHundred.statements).toBeLessThanOrEqual(zero.statements + 2);
  });
});
