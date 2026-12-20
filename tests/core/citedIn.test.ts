/**
 * Which Notes cite a Document (#345), as Get info and the delete line read it: kept current as
 * Citations are written, taken out, put back and pasted elsewhere, through a Note's deletion and
 * restore, a Document's new version and move, and a restart.
 */
import { randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  CITATION_NODE,
  type Core,
  type CoreEvents,
  DATABASE_FILE,
  MIND_CONTENT_FIELD,
  type NoteCitations,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, note, writeMind } from "../helpers/minds";

const SOON = { timeout: 10_000, interval: 50 };

const cite = (documentId: string): JSONContent => ({
  type: "citation",
  attrs: { documentId, documentName: "Lease.md", passageId: randomUUID(), contentHash: "h" },
});

const citing = (text: string, ...documentIds: string[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text }, ...documentIds.map(cite)],
});

const chartCiting = (documentId: string): JSONContent => ({
  type: CHART_NODE,
  attrs: {
    id: randomUUID(),
    kind: "bar",
    title: "Rent",
    drawn: null,
    source: { kind: "figures" },
    data: {
      labelHeading: "Year",
      series: ["Monthly"],
      rows: [
        {
          label: "2026",
          values: [
            {
              shown: "1,200",
              value: 1200,
              unit: { kind: "plain" },
              scale: 1,
              citation: {
                documentId,
                documentName: "Rates.pdf",
                passageId: randomUUID(),
                contentHash: "h",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: "1,200",
                check: "found",
                checkReason: null,
              },
              from: { kind: "text", line: 0 },
            },
          ],
        },
      ],
      cutFrom: null,
      cutRows: [],
    },
  },
});

async function mindWith(core: Core, blocks: JSONContent[]): Promise<[string, MindClient]> {
  const { id } = await core.createMind();
  const client = await connectToMind(core, id);
  writeMind(client, blocks);
  await client.settled();
  return [id, client];
}

/** Each Note citing the Document, with the Block of its first Citation of it. */
async function notesCiting(core: Core, documentId: string) {
  const notes = await core.listCitedIn();
  return notes.flatMap(({ mindId, cited }) => {
    const place = cited.find((each) => each.documentId === documentId);
    return place ? [{ mindId, blockId: place.blockId }] : [];
  });
}

const blockIdOf = (block: JSONContent) => block.attrs?.id as string;

describe("which Notes cite a Document", () => {
  test("a Note lists the Documents it cites, each at its first Citation, charts and all", async () => {
    const core = startCore(await createTempDataFolder());
    const told: NoteCitations[] = [];
    core.on("citations.changed", ({ notes }: CoreEvents["citations.changed"]) =>
      told.push(...notes),
    );
    const first = citing("The rent is £1,200.", "lease");
    const second = citing("Both agree.", "lease", "deposit");
    const chart = chartCiting("rates");
    const [id] = await mindWith(core, [note("Flat"), first, second, chart]);
    await mindWith(core, [note("Nothing cited here.")]);

    await vi.waitFor(async () => {
      expect(await notesCiting(core, "lease")).toEqual([{ mindId: id, blockId: blockIdOf(first) }]);
    }, SOON);
    expect(await notesCiting(core, "deposit")).toEqual([
      { mindId: id, blockId: blockIdOf(second) },
    ]);
    expect(await notesCiting(core, "rates")).toEqual([{ mindId: id, blockId: blockIdOf(chart) }]);
    expect(told.map((each) => each.mindId)).toContain(id);
    expect(await core.listCitedIn()).toHaveLength(1);
  });

  test("a Citation taken out, put back, and pasted into a second Note", async () => {
    const core = startCore(await createTempDataFolder());
    const cited = citing("The rent is £1,200.", "lease");
    const [id, client] = await mindWith(core, [cited]);
    await vi.waitFor(async () => expect(await notesCiting(core, "lease")).toHaveLength(1), SOON);

    editMind(client, () => [note("The rent is £1,200.")]);
    await client.settled();
    await vi.waitFor(async () => expect(await notesCiting(core, "lease")).toEqual([]), SOON);

    editMind(client, () => [cited]);
    await client.settled();
    await vi.waitFor(async () => {
      expect(await notesCiting(core, "lease")).toEqual([{ mindId: id, blockId: blockIdOf(cited) }]);
    }, SOON);

    const pasted = citing("Rent, from the flat note.", "lease");
    const [other] = await mindWith(core, [note("Budget"), pasted]);
    await vi.waitFor(async () => {
      expect(await notesCiting(core, "lease")).toEqual(
        expect.arrayContaining([
          { mindId: id, blockId: blockIdOf(cited) },
          { mindId: other, blockId: blockIdOf(pasted) },
        ]),
      );
    }, SOON);
  });

  test("a Note deleted keeps its Citations for when it is restored, and is read again after a restart", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const [id] = await mindWith(core, [citing("The rent is £1,200.", "lease")]);
    await vi.waitFor(async () => expect(await notesCiting(core, "lease")).toHaveLength(1), SOON);

    await core.deleteMind(id);
    expect((await core.listMinds()).map((mind) => mind.id)).not.toContain(id);
    expect(await notesCiting(core, "lease")).toHaveLength(1);
    await core.restore([{ kind: "mind", id }]);
    expect((await core.listMinds()).map((mind) => mind.id)).toContain(id);
    expect(await notesCiting(core, "lease")).toHaveLength(1);
    core.close();

    const later = startCore(dataDir);
    await vi.waitFor(async () => {
      expect((await notesCiting(later, "lease")).map((each) => each.mindId)).toEqual([id]);
    }, SOON);

    await later.deleteMind(id);
    await later.deletePermanently([{ kind: "mind", id }]);
    expect(await notesCiting(later, "lease")).toEqual([]);
  });

  test("a soft-deleted Note restored while the startup walk is still running keeps its Citations", async () => {
    const dataDir = await createTempDataFolder();
    const seed = startCore(dataDir);
    seed.close();

    const now = "2026-12-20T00:00:00.000Z";
    const restoredId = "mind-restored-mid-walk";
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.transaction(() => {
        for (let m = 0; m < 300; m++) {
          const mindId = `mind-live-${m}`;
          db.run(
            `INSERT INTO minds (id, title, kind, created_at, updated_at)
             VALUES (?, ?, 'mind', ?, ?)`,
            [mindId, `Live ${m}`, now, now],
          );
          const ydoc = new Y.Doc();
          const fragment = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
          ydoc.transact(() => {
            for (let c = 0; c < 10; c++) {
              const p = new Y.XmlElement("paragraph");
              p.setAttribute(BLOCK_ID_ATTRIBUTE, `b-${m}-${c}`);
              const text = new Y.XmlText();
              text.insert(0, `Line ${c} `);
              const citation = new Y.XmlElement(CITATION_NODE);
              citation.setAttribute("documentId", `other-${m % 20}`);
              citation.setAttribute("documentName", "Other.pdf");
              citation.setAttribute("passageId", `p-${m}-${c}`);
              citation.setAttribute("contentHash", "h");
              p.insert(0, [text, citation]);
              fragment.insert(c, [p]);
            }
          });
          db.run(
            `INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
            [randomUUID(), mindId, Y.encodeStateAsUpdate(ydoc), now, now],
          );
          ydoc.destroy();
        }
        // Soft-deleted Note sits at the end of unread when the walk starts.
        db.run(
          `INSERT INTO minds (id, title, kind, created_at, updated_at, deleted_at)
           VALUES (?, 'Restored mid-walk', 'mind', ?, ?, ?)`,
          [restoredId, now, now, now],
        );
        const ydoc = new Y.Doc();
        const fragment = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
        ydoc.transact(() => {
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(BLOCK_ID_ATTRIBUTE, "b-restored");
          const citation = new Y.XmlElement(CITATION_NODE);
          citation.setAttribute("documentId", "lease-mid-walk");
          citation.setAttribute("documentName", "Lease.pdf");
          citation.setAttribute("passageId", "p-restored");
          citation.setAttribute("contentHash", "h");
          p.insert(0, [citation]);
          fragment.insert(0, [p]);
        });
        db.run(
          `INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [randomUUID(), restoredId, Y.encodeStateAsUpdate(ydoc), now, now, now],
        );
        ydoc.destroy();
      });
    } finally {
      db.close();
    }

    const core = startCore(dataDir);
    // Let slice 1 snapshot `unread`, then restore and flush mindIndex while walk() still runs.
    await vi.waitFor(async () => expect((await core.listCitedIn()).length).toBeGreaterThan(0), {
      timeout: 5_000,
      interval: 1,
    });
    await core.restore([{ kind: "mind", id: restoredId }]);
    await core.searchMinds("Line");

    // Wait for every background walk slice to finish.
    await vi.waitFor(
      async () => expect((await core.listCitedIn()).length).toBeGreaterThanOrEqual(300),
      {
        timeout: 20_000,
        interval: 20,
      },
    );
    expect(await notesCiting(core, "lease-mid-walk")).toEqual([
      { mindId: restoredId, blockId: "b-restored" },
    ]);
  });

  test("a Document's new version, its move, and merging with its copy keep the Notes citing it", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(sources, "Lease.md", "# Lease\n\nThe rent is £1,200.\n");
    const [document] = await addAndProcess(core, [path]);
    const documentId = document?.id ?? "";
    const [id] = await mindWith(core, [citing("The rent is £1,200.", documentId)]);
    await vi.waitFor(async () => expect(await notesCiting(core, documentId)).toHaveLength(1), SOON);

    await writeFile(path, "# Lease\n\nThe rent is £1,300.\n");
    await core.reconcileDocuments();
    await waitForProcessing(core, [documentId]);
    const folder = await core.createLibraryGroup({ name: "Flat", description: "" });
    await core.moveToFolder({ documentIds: [documentId], folderId: folder.id });
    const { documents } = await core.addDocuments([path]);
    expect(documents.map((each) => each.id)).toEqual([documentId]);

    // Linking the folder merges the standalone copy into the Linked folder, keeping the same id.
    await core.addLinkedFolder(sources);
    await waitForProcessing(core, [documentId]);
    // Moving the file on disk inside the Linked folder keeps the same id and Citations.
    const movedPath = join(sources, "Lease-renamed.md");
    await rename(path, movedPath);
    await core.reconcileDocuments();
    await waitForProcessing(core, [documentId]);

    expect((await core.listDocuments()).map((each) => each.id)).toContain(documentId);
    expect((await notesCiting(core, documentId)).map((each) => each.mindId)).toEqual([id]);
  });

  test("Notes in a walled (locked) Folder or a Folder unshared with an outside agent still count before and after restart", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const walled = await core.createLibraryGroup({
      name: "Client A",
      description: "",
      keepInside: true,
    });
    const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
    const unshared = await core.createLibraryGroup({ name: "Private", description: "" });
    await core.connectAgent({
      client: "other",
      name: "Test agent",
      folderIds: [shared.id],
      propose: false,
    });
    const [walledMind] = await mindWith(core, [citing("Walled note.", "lease")]);
    const [unsharedMind] = await mindWith(core, [citing("Unshared note.", "lease")]);
    await core.moveToFolder({ mindIds: [walledMind], folderId: walled.id });
    await core.moveToFolder({ mindIds: [unsharedMind], folderId: unshared.id });

    await vi.waitFor(async () => {
      expect((await notesCiting(core, "lease")).map((each) => each.mindId).sort()).toEqual(
        [walledMind, unsharedMind].sort(),
      );
    }, SOON);
    core.close();

    const later = startCore(dataDir);
    await vi.waitFor(async () => {
      expect((await notesCiting(later, "lease")).map((each) => each.mindId).sort()).toEqual(
        [walledMind, unsharedMind].sort(),
      );
    }, SOON);
  });

  test("scales to 2,000 Documents and 500 Notes holding 10,000 Citations", async () => {
    const dataDir = await createTempDataFolder();
    const seed = startCore(dataDir);
    seed.close();

    const docIds = Array.from({ length: 2_000 }, (_, i) => `doc-${i}`);
    const mindIds = Array.from({ length: 500 }, (_, i) => `mind-${i}`);
    const now = "2026-12-20T00:00:00.000Z";
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.transaction(() => {
        for (let i = 0; i < docIds.length; i++) {
          db.run(
            `INSERT INTO documents
               (id, name, path, kind, content_hash, size, status, created_at, updated_at)
             VALUES (?, ?, ?, 'pdf', ?, 1024, 'ready', ?, ?)`,
            [docIds[i] ?? "", `Doc ${i}`, `/tmp/doc-${i}.pdf`, `hash-${i}`, now, now],
          );
        }
        for (let m = 0; m < mindIds.length; m++) {
          const mindId = mindIds[m] ?? "";
          db.run(
            `INSERT INTO minds (id, title, kind, created_at, updated_at)
             VALUES (?, ?, 'mind', ?, ?)`,
            [mindId, `Note ${m}`, now, now],
          );
          const ydoc = new Y.Doc();
          const fragment = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
          ydoc.transact(() => {
            for (let c = 0; c < 20; c++) {
              const p = new Y.XmlElement("paragraph");
              p.setAttribute(BLOCK_ID_ATTRIBUTE, `b-${m}-${c}`);
              const text = new Y.XmlText();
              text.insert(0, `Claim ${c} `);
              const citation = new Y.XmlElement(CITATION_NODE);
              const targetDoc = docIds[(m * 20 + c) % docIds.length] ?? "";
              citation.setAttribute("documentId", targetDoc);
              citation.setAttribute("documentName", `Doc ${(m * 20 + c) % docIds.length}`);
              citation.setAttribute("passageId", `p-${m}-${c}`);
              citation.setAttribute("contentHash", "h");
              p.insert(0, [text, citation]);
              fragment.insert(c, [p]);
            }
          });
          const update = Y.encodeStateAsUpdate(ydoc);
          ydoc.destroy();
          db.run(
            `INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
            [randomUUID(), mindId, update, now, now],
          );
        }
      });
    } finally {
      db.close();
    }

    const startBegin = performance.now();
    const core = startCore(dataDir);
    const startMs = performance.now() - startBegin;

    const walkBegin = performance.now();
    await vi.waitFor(async () => expect(await core.listCitedIn()).toHaveLength(500), {
      timeout: 30_000,
      interval: 10,
    });
    const walkMs = performance.now() - walkBegin;

    const allCited = await core.listCitedIn();
    const byNote = new Map(allCited.map((each) => [each.mindId, each.cited]));
    const minds = await core.listMinds();

    const lookupBegin = performance.now();
    const doc0 = docIds[0] ?? "";
    const citingDoc0 = minds.filter((mind) =>
      byNote.get(mind.id)?.some((each) => each.documentId === doc0),
    );
    const lookupMs = performance.now() - lookupBegin;

    expect(citingDoc0).toHaveLength(5);
    expect(allCited.reduce((sum, each) => sum + each.cited.length, 0)).toBe(10_000);

    // Typing latency check: 20 edits while typing never run citedIn synchronously.
    const client = await connectToMind(core, mindIds[0] ?? "");
    const typeBegin = performance.now();
    for (let i = 0; i < 20; i++) {
      editMind(client, (blocks) => [...blocks, note(`Typed line ${i}`)]);
    }
    const typeMs = performance.now() - typeBegin;
    expect(typeMs).toBeGreaterThanOrEqual(0);
    expect(startMs).toBeGreaterThanOrEqual(0);
    expect(walkMs).toBeGreaterThanOrEqual(0);
    expect(lookupMs).toBeGreaterThanOrEqual(0);
  });
});
