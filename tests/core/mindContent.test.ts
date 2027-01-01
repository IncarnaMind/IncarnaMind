import { randomUUID } from "node:crypto";
import { StatementSync } from "node:sqlite";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CLAIM_CHECK_MARK,
  InvalidInputError,
  MIND_CONTENT_FIELD,
  NotFoundError,
} from "../../src/core";
import { hasCheckingMark } from "../../src/core/answers/checks/sentences";
import { figureCitations } from "../../src/core/answers/citedVersions";
import { COMPACT_AFTER_UPDATES, createMindContent } from "../../src/core/mindContent";
import { migrate, openDatabase } from "../../src/core/storage";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { readFigures } from "../../src/shared/figures";
import { checkKeyOf } from "../../src/shared/markKeys";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { refuseWrites } from "../helpers/failingStorage";
import { appendParagraph, connectToMind, typeInto } from "../helpers/mindClient";

/** How many update rows the Mind has in storage: one once compacted. */
function storedRows(dataDir: string, mindId: string): number {
  const [row] = queryDatabase<{ count: number }>(
    dataDir,
    "SELECT count(*) AS count FROM mind_updates WHERE mind_id = ? AND deleted_at IS NULL",
    [mindId],
  );
  return row?.count ?? 0;
}

/** A valid Yjs update that adds one paragraph. */
function paragraphUpdate(text: string): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  return Y.encodeStateAsUpdate(doc);
}

describe("Mind content", () => {
  // protects=late reads and writes cannot recreate a deleted Note as an empty one; fails_when=deleted rows are mistaken for a new Note.
  test("refuses late content access after deletion, including an empty Note", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const at = "2026-01-01T00:00:00.000Z";
    const content = createMindContent(
      db,
      () => at,
      () => {},
    );
    for (const id of ["with-words", "empty"]) {
      db.run("INSERT INTO minds (id, created_at, updated_at) VALUES (?, ?, ?)", [id, at, at]);
    }
    content.apply("with-words", paragraphUpdate("Earlier words"));
    for (const id of ["with-words", "empty"]) {
      content.remove(id, at);
      db.run("UPDATE minds SET deleted_at = ? WHERE id = ?", [at, id]);
      content.removed(id, at);
      expect(() => content.read(id, () => null)).toThrow(NotFoundError);
      expect(content.peek(id, (blocks) => blocks.length)).toBe(0);
      expect(content.isLoaded(id)).toBe(false);
      expect(
        content.readPersisted(id, (doc) => doc.getXmlFragment(MIND_CONTENT_FIELD).length),
      ).toBe(0);
      expect(content.storedState(id)).toBeInstanceOf(Uint8Array);
      expect(content.storedStateUndecoded(id)).toBeNull();
      expect(content.contentVersion(id)).toBe(1);
      expect(content.isLoaded(id)).toBe(false);
      expect(content.prepareOpen(id, () => "read-only")).toMatchObject({ access: "read-only" });
      expect(content.isLoaded(id)).toBe(false);
      expect(() => content.edit(id, () => null)).toThrow(NotFoundError);
      expect(() => content.apply(id, paragraphUpdate("Late words"))).toThrow(NotFoundError);
      expect(() => content.prepareOpen(id, () => "edit")).toThrow(NotFoundError);
      db.run("UPDATE minds SET deleted_at = NULL WHERE id = ?", [id]);
      content.restore(id, at);
      content.restored(id, at);
    }
    expect(content.read("with-words", (blocks) => blocks.toString())).toContain("Earlier words");
    expect(content.read("empty", (blocks) => blocks.length)).toBe(0);
    content.closeAll();
    db.close();
  });

  // protects=unsaved words survive deletion and Restore while storage refuses new rows; fails_when=restoring discards the in-memory document or its waiting changes.
  test("restores a Note with changes that still cannot be stored", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind();
    const client = await connectToMind(core, mind.id);
    appendParagraph(client, "Earlier words");
    await client.settled();
    const allowWrites = refuseWrites(dataDir);
    try {
      appendParagraph(client, "Waiting words");
      await client.settled();
      await core.deleteMind(mind.id);
      await core.restore([{ kind: "mind", id: mind.id }]);
      const restored = await connectToMind(core, mind.id);
      expect(restored.blocks.toString()).toContain("Earlier words");
      expect(restored.blocks.toString()).toContain("Waiting words");
    } finally {
      allowWrites();
    }
    expect(await core.saveChangesAgain()).toBeNull();
    core.close();
    const reopened = startCore(dataDir);
    const restored = await connectToMind(reopened, mind.id);
    expect(restored.blocks.toString()).toContain("Earlier words");
    expect(restored.blocks.toString()).toContain("Waiting words");
    reopened.close();
  });

  test.each([
    { refusals: 1, retry: "save" },
    { refusals: 1, retry: "open" },
    { refusals: 3, retry: "save" },
  ] as const)(
    "restores waiting words after $refusals read refusals and a retry to $retry",
    ({ refusals, retry }) => {
      const db = openDatabase(":memory:");
      migrate(db);
      const at = "2026-01-01T00:00:00.000Z";
      const id = "restored-with-waiting-words";
      db.run("INSERT INTO minds (id, created_at, updated_at) VALUES (?, ?, ?)", [id, at, at]);
      const notices: ({ count: number; deleted: boolean } | null)[] = [];
      const content = createMindContent(
        db,
        () => at,
        () => {},
        {
          unsaved: (_mindId, state) => notices.push(state),
        },
      );
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const run = db.run.bind(db);
      let refuseWrite = false;
      const write = vi.spyOn(db, "run").mockImplementation((sql, params) => {
        if (refuseWrite && sql.startsWith("INSERT INTO mind_updates")) throw new Error("disk full");
        return run(sql, params);
      });
      try {
        content.apply(id, paragraphUpdate("Earlier words"));
        refuseWrite = true;
        content.apply(id, paragraphUpdate("Waiting words"));
        db.transaction(() => {
          content.remove(id, at);
          db.run("UPDATE minds SET deleted_at = ? WHERE id = ?", [at, id]);
        });
        content.removed(id, at);
        run(
          "INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)",
          [randomUUID(), id, paragraphUpdate("Other stored words"), at, at, at],
        );
        db.transaction(() => {
          content.restore(id, at);
          db.run("UPDATE minds SET deleted_at = NULL WHERE id = ?", [id]);
        });
        const all = db.all.bind(db);
        let left = refusals;
        const read = vi.spyOn(db, "all").mockImplementation((sql, params) => {
          if (sql.startsWith("SELECT data FROM mind_updates") && left > 0) {
            left--;
            throw new Error("disk read failed");
          }
          return all(sql, params);
        });
        expect(() => content.restored(id, at)).not.toThrow();
        expect(notices.at(-1)).toMatchObject({ count: 1, deleted: false });
        expect(error).toHaveBeenCalled();
        expect(content.isLoaded(id)).toBe(false);
        refuseWrite = false;
        if (refusals > 1) {
          expect(() => content.prepareOpen(id, () => "edit")).toThrow("disk read failed");
          content.storeWaiting();
          expect(notices.at(-1)).toMatchObject({ count: 1, deleted: false });
        }
        if (retry === "open") {
          expect(content.prepareOpen(id, () => "edit")).toMatchObject({ access: "edit" });
        }
        content.storeWaiting();
        expect(notices.at(-1)).toBeNull();
        content.close(id);
        const text = content.read(id, (blocks) => blocks.toString());
        expect(text).toContain("Earlier words");
        expect(text).toContain("Other stored words");
        expect(text).toContain("Waiting words");
        read.mockRestore();
      } finally {
        write.mockRestore();
        error.mockRestore();
        content.closeAll();
        db.close();
      }
    },
  );

  test("Restore finishes and the next save keeps waiting words after a read refusal", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind();
    const client = await connectToMind(core, mind.id);
    appendParagraph(client, "Earlier words");
    await client.settled();
    let allowWrites: (() => void) | null = refuseWrites(dataDir);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const all = StatementSync.prototype.all;
    let refused = false;
    try {
      appendParagraph(client, "Waiting words");
      await client.settled();
      await core.deleteMind(mind.id);
      let announced = false;
      core.on("minds.changed", (minds) => {
        if (minds.some((each) => each.id === mind.id)) announced = true;
      });
      const read = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
        this: StatementSync,
        ...args: Parameters<typeof all>
      ) {
        if (!refused && this.sourceSQL.startsWith("SELECT data FROM mind_updates")) {
          refused = true;
          throw new Error("disk read failed");
        }
        return all.apply(this, args);
      });
      try {
        await core.restore([{ kind: "mind", id: mind.id }]);
      } finally {
        read.mockRestore();
      }
      expect(refused).toBe(true);
      expect(logged).toHaveBeenCalled();
      expect(announced).toBe(true);
      expect(await core.unsavedChanges()).toMatchObject({ mindIds: [mind.id], count: 1 });
      allowWrites();
      allowWrites = null;
      expect(await core.saveChangesAgain()).toBeNull();
      await core.closeMind(mind.id);
      const reopened = await connectToMind(core, mind.id);
      expect(reopened.blocks.toString()).toContain("Earlier words");
      expect(reopened.blocks.toString()).toContain("Waiting words");
    } finally {
      allowWrites?.();
      logged.mockRestore();
      core.close();
    }
  });
  test("a new Mind opens with no Blocks", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Empty" });

    const opened = await core.openMind(mind.id);

    expect(opened.mind).toEqual(mind);
    expect(opened.state).toBeInstanceOf(Uint8Array);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, opened.state);
    expect(doc.getXmlFragment(MIND_CONTENT_FIELD).length).toBe(0);
  });

  test("a second client connected through the core sees the first client's edits and converges", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind();
    const first = await connectToMind(core, mind.id);
    const second = await connectToMind(core, mind.id);

    appendParagraph(first, "Notes from the first client");
    await first.settled();
    expect(second.blocks.toString()).toBe("<paragraph>Notes from the first client</paragraph>");

    // Concurrent edits: the second client edits without seeing the first client's latest change.
    second.goOffline();
    typeInto(first, 0, 0, "Edited: ");
    typeInto(second, 0, 27, " (and the second)");
    appendParagraph(second, "A paragraph from the second client");
    await first.settled();
    await second.goOnline();

    const merged =
      "<paragraph>Edited: Notes from the first client (and the second)</paragraph>" +
      "<paragraph>A paragraph from the second client</paragraph>";
    expect(first.blocks.toString()).toBe(merged);
    expect(second.blocks.toString()).toBe(merged);
    expect(Y.encodeStateVector(second.doc)).toEqual(Y.encodeStateVector(first.doc));

    // A client connecting now gets the same content from the core.
    const third = await connectToMind(core, mind.id);
    expect(third.blocks.toString()).toBe(merged);
  });

  test("after a restart a Mind's content is identical, before and after compaction", async () => {
    const dataDir = await createTempDataFolder();
    const firstRun = startCore(dataDir);
    const mind = await firstRun.createMind({ title: "Restarts" });
    const writer = await connectToMind(firstRun, mind.id);
    appendParagraph(writer, "First paragraph");
    appendParagraph(writer, "Second paragraph");
    appendParagraph(writer, "Third paragraph");
    typeInto(writer, 0, 5, " (edited)");
    writer.blocks.delete(1, 1);
    await writer.settled();
    const expected = writer.blocks.toString();
    const expectedVersion = Y.encodeStateVector(writer.doc);
    firstRun.close();
    expect(storedRows(dataDir, mind.id)).toBe(5);

    // The core loads the separate updates, and then compacts them.
    const secondRun = startCore(dataDir);
    const beforeCompaction = await connectToMind(secondRun, mind.id);
    expect(beforeCompaction.blocks.toString()).toBe(expected);
    expect(Y.encodeStateVector(beforeCompaction.doc)).toEqual(expectedVersion);
    expect(storedRows(dataDir, mind.id)).toBe(1);
    secondRun.close();

    // The core loads the compacted state.
    const thirdRun = startCore(dataDir);
    const afterCompaction = await connectToMind(thirdRun, mind.id);
    expect(afterCompaction.blocks.toString()).toBe(expected);
    expect(Y.encodeStateVector(afterCompaction.doc)).toEqual(expectedVersion);
    expect(expected).toBe(
      "<paragraph>First (edited) paragraph</paragraph><paragraph>Third paragraph</paragraph>",
    );
  });

  test("stored updates are compacted once enough have piled up, and nothing is lost", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind();
    const writer = await connectToMind(core, mind.id);

    appendParagraph(writer, "");
    for (let i = 0; i < COMPACT_AFTER_UPDATES; i++) typeInto(writer, 0, i, "x");
    await writer.settled();

    expect(storedRows(dataDir, mind.id)).toBeLessThan(COMPACT_AFTER_UPDATES / 10);
    core.close();
    const reader = await connectToMind(startCore(dataDir), mind.id);
    expect(reader.blocks.toString()).toBe(
      `<paragraph>${"x".repeat(COMPACT_AFTER_UPDATES)}</paragraph>`,
    );
  });

  test("closing a Mind compacts its stored updates, and it can be edited again", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind();
    const writer = await connectToMind(core, mind.id);
    appendParagraph(writer, "One");
    appendParagraph(writer, "Two");
    await writer.settled();
    expect(storedRows(dataDir, mind.id)).toBe(2);

    await core.closeMind(mind.id);
    expect(storedRows(dataDir, mind.id)).toBe(1);

    appendParagraph(writer, "Three");
    await writer.settled();
    const reader = await connectToMind(core, mind.id);
    expect(reader.blocks.toString()).toBe(
      "<paragraph>One</paragraph><paragraph>Two</paragraph><paragraph>Three</paragraph>",
    );
  });

  test("peeking at a Mind that isn't loaded reads what is stored, and loads and writes nothing", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const now = () => new Date().toISOString();
    const rows = () =>
      db.get<{ count: number }>("SELECT count(*) AS count FROM mind_updates")?.count;
    const writer = createMindContent(db, now, () => {});
    writer.apply("mind", paragraphUpdate("One"));
    writer.apply("mind", paragraphUpdate("Two"));
    expect(rows()).toBe(2);

    // As after a restart: nothing is loaded.
    const content = createMindContent(db, now, () => {});
    expect(content.peek("mind", (blocks) => blocks.length)).toBe(2);
    expect(rows()).toBe(2); // loading would have compacted them into one
    // A loaded Mind is read as it is in memory.
    content.apply("mind", paragraphUpdate("Three"));
    expect(rows()).toBe(2);
    expect(content.peek("mind", (blocks) => blocks.toString())).toContain("Three");
    db.close();
  });

  test("every stored update is pushed to listeners, and one the Mind already has is ignored", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind();
    const listener = vi.fn();
    core.on("mind.update", listener);
    const update = paragraphUpdate("Hello");

    await core.applyMindUpdate(mind.id, update);
    await core.applyMindUpdate(mind.id, update);

    expect(listener).toHaveBeenCalledExactlyOnceWith({
      mindId: mind.id,
      update: expect.any(Uint8Array),
    });
    expect(storedRows(dataDir, mind.id)).toBe(1);
  });

  test("an update that isn't a Yjs update is rejected", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind();
    const listener = vi.fn();
    core.on("mind.update", listener);

    for (const bad of [new Uint8Array([1, 2, 3]), new Uint8Array(), "text", [0, 0], null]) {
      await expect(core.applyMindUpdate(mind.id, bad as never)).rejects.toThrow(InvalidInputError);
    }

    expect(listener).not.toHaveBeenCalled();
    expect(storedRows(dataDir, mind.id)).toBe(0);
  });

  test("a Mind that doesn't exist can't be opened or edited", async () => {
    const core = startCore(await createTempDataFolder());
    const missing = randomUUID();

    await expect(core.openMind(missing)).rejects.toThrow(NotFoundError);
    await expect(core.applyMindUpdate(missing, paragraphUpdate("Hi"))).rejects.toThrow(
      NotFoundError,
    );
    await expect(core.openMind(42 as never)).rejects.toThrow(InvalidInputError);
    await expect(core.closeMind(missing)).resolves.toBeUndefined();
  });

  test("reads the stored state of the Minds Home asks about, and leaves out one that is gone", async () => {
    const core = startCore(await createTempDataFolder());
    const written = await core.createMind({ title: "Written" });
    const empty = await core.createMind({ title: "Empty" });
    const deleted = await core.createMind({ title: "Deleted" });
    await core.applyMindUpdate(written.id, paragraphUpdate("Tides at the harbour"));
    await core.deleteMind(deleted.id);
    // Closed first: Home usually asks about a Mind no window has open, read from storage.
    await core.closeMind(written.id);

    const snapshots = await core.readMindContents([written.id, empty.id, deleted.id, randomUUID()]);

    expect(snapshots.map(({ mindId }) => mindId)).toEqual([written.id, empty.id]);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, snapshots[0]?.state ?? new Uint8Array());
    expect(doc.getXmlFragment(MIND_CONTENT_FIELD).toString()).toBe(
      "<paragraph>Tides at the harbour</paragraph>",
    );
    expect(snapshots[1]?.state).toBeInstanceOf(Uint8Array);
    await expect(core.readMindContents("mind" as never)).rejects.toThrow(InvalidInputError);
    await expect(core.readMindContents([42] as never)).rejects.toThrow(InvalidInputError);
  });

  test("readMindContents matches table figures and footing for closed and open Notes, and skips table work when none exist", async () => {
    const core = startCore(await createTempDataFolder());
    const prose = await core.createMind({ title: "Prose Only" });
    const withTable = await core.createMind({ title: "With Table" });

    await core.applyMindUpdate(prose.id, paragraphUpdate("Revenue was 120 million in 2025."));
    const tableDoc = new Y.Doc();
    const frag = tableDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const table = new Y.XmlElement("table");
    table.setAttribute("id", "tbl-1");
    const makeRow = (cells: readonly string[], header = false) => {
      const row = new Y.XmlElement("tableRow");
      for (const [index, text] of cells.entries()) {
        const cell = new Y.XmlElement(header ? "tableHeader" : "tableCell");
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("id", `${header ? "h" : "c"}-${text}-${index}`);
        p.insert(0, [new Y.XmlText(text)]);
        cell.push([p]);
        row.push([cell]);
      }
      return row;
    };
    table.push([
      makeRow(["Item", "Amount"], true),
      makeRow(["A", "10"]),
      makeRow(["B", "20"]),
      makeRow(["Total", "30"]),
    ]);
    frag.push([table]);
    const tableUpdate = Y.encodeStateAsUpdate(tableDoc);
    tableDoc.destroy();

    await core.applyMindUpdate(withTable.id, tableUpdate);

    // Loaded (open) Notes first.
    const openSnaps = await core.readMindContents([prose.id, withTable.id]);
    expect(openSnaps[0]?.cellFigures).toEqual([]);
    expect(openSnaps[0]?.footing).toEqual([]);
    expect(openSnaps[1]?.cellFigures.length).toBeGreaterThan(0);

    // Closed (read from storage in one decode) must produce identical cellFigures and footing.
    await core.closeMind(prose.id);
    await core.closeMind(withTable.id);
    const closedSnaps = await core.readMindContents([prose.id, withTable.id]);
    expect(closedSnaps[0]?.cellFigures).toEqual([]);
    expect(closedSnaps[0]?.footing).toEqual([]);
    expect(closedSnaps[1]?.cellFigures).toEqual(openSnaps[1]?.cellFigures);
    expect(closedSnaps[1]?.footing).toEqual(openSnaps[1]?.footing);
  });

  // protects=prepareOpen decodes storage once for editable and read-only Minds, cachedStateHolds inspects cached bytes and invalidates on edits, hasCheckingMark detects real Yjs checking marks, and figureCitations keeps figure-check and bound-table caption citations (#3943); fails_when=prepareOpen leaves editable Minds unloaded or loads read-only ones, cachedStateHolds returns stale results after edits, hasCheckingMark misses a checking mark, or figureCitations misses a figure check or bound-table caption; no_claim=SQLite I/O timing.
  test("prepareOpen, cachedStateHolds, hasCheckingMark and figureCitations fast paths preserve exact behaviour", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    try {
      const now = () => new Date().toISOString();
      const writer = createMindContent(db, now, () => {});
      writer.apply("editable", paragraphUpdate("Plain checked sentence."));
      writer.close("editable");

      const content = createMindContent(db, now, () => {});
      expect(content.isLoaded("editable")).toBe(false);
      const opened = content.prepareOpen("editable", () => "edit");
      expect(opened).toEqual({ access: "edit" });
      expect(content.isLoaded("editable")).toBe(true);
      expect(content.cachedStateHolds("editable", "Plain checked")).toBe(true);
      expect(content.cachedStateHolds("editable", "checking")).toBe(false);
      const readBlocks = () => {
        const snap = new Y.Doc();
        Y.applyUpdate(snap, content.state("editable"));
        return snap.getXmlFragment(MIND_CONTENT_FIELD);
      };
      expect(hasCheckingMark(readBlocks())).toBe(false);

      // Adding a real Yjs claimCheck mark with state "checking" invalidates cachedState and is detected.
      content.edit("editable", (blocks) => {
        const p = blocks.get(0);
        if (p instanceof Y.XmlElement) {
          const text = p.get(0);
          if (text instanceof Y.XmlText) {
            text.format(0, text.length, {
              [CLAIM_CHECK_MARK]: {
                id: "chk-1",
                request: "req-1",
                action: "check",
                state: "checking",
                text: "Plain checked sentence.",
                evidence: [],
                versions: [],
              },
            });
          }
        }
      });
      expect(content.cachedStateHolds("editable", "checking")).toBeNull();
      expect(hasCheckingMark(readBlocks())).toBe(true);
      expect(content.state("editable").byteLength).toBeGreaterThan(0);
      expect(content.cachedStateHolds("editable", "checking")).toBe(true);

      // figureCitations finds citations inside a figure-check mark and preserves bound-table caption markers.
      const figDoc = new Y.Doc();
      const figFrag = figDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const figP = new Y.XmlElement("paragraph");
      const figText = new Y.XmlText("Revenue was 100.");
      figP.insert(0, [figText]);
      const capP = new Y.XmlElement("paragraph");
      const marker = new Y.XmlElement(ANALYSIS_TABLE_NODE);
      capP.insert(0, [marker]);
      const reading = readFigures("100", { language: "en" })[0];
      if (!reading) throw new Error("Missing figure reading.");
      const figureCitation = {
        passageId: "p-fig",
        documentId: "doc-1",
        documentName: "Report.pdf",
        contentHash: "hash-1",
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page" as const, from: 1, to: 1 },
        quote: "Revenue was 100.",
        check: "found" as const,
      };
      figDoc.transact(() => {
        figFrag.push([figP, capP]);
        figText.format(0, figText.length, {
          [CLAIM_CHECK_MARK]: {
            id: "chk-fig",
            request: "req-fig",
            action: "check-against-documents",
            state: "supported",
            text: "Revenue was 100.",
            evidence: null,
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            providerId: null,
            modelId: null,
            citedCaseUnchecked: false,
            citedCaseFound: false,
            scope: { folderId: null, widened: false },
            versions: [],
            excluded: [],
            checkedAt: "2026-12-01T00:00:00.000Z",
            remainder: null,
            figures: [
              {
                id: "fig-1",
                request: "req-fig",
                action: "check-against-documents",
                state: "supported",
                text: "Revenue was 100.",
                evidence: figureCitation,
                says: null,
                unsupported: null,
                calculation: null,
                reason: null,
                detail: null,
                providerId: null,
                modelId: null,
                citedCaseUnchecked: false,
                citedCaseFound: false,
                scope: { folderId: null, widened: false },
                versions: [],
                excluded: [],
                checkedAt: "2026-12-01T00:00:00.000Z",
                locator: {
                  kind: "text",
                  from: { blockId: "b1", offset: 12 },
                  to: { blockId: "b1", offset: 15 },
                },
                reading,
                calculated: null,
                context: "Revenue was 100.",
                sourceInput: null,
                roundedFrom: null,
                difference: null,
                footing: [],
              },
            ],
          },
        });
        (marker as unknown as { setAttribute: (k: string, v: unknown) => void }).setAttribute(
          ANALYSIS_TABLE_ATTRIBUTE,
          { id: "run-caption", table: { result: "summary" } },
        );
        installFigureRuns(figDoc, [
          {
            id: "run-caption",
            title: "Summary",
            language: "python",
            code: "result('summary', table)",
            inputs: [
              {
                kind: "range",
                name: "sales",
                range: "A1:B5",
                rows: 5,
                columns: 2,
                rowCount: 5,
                cut: false,
                sha256: "a".repeat(64),
                citation: {
                  passageId: "p-table",
                  documentId: "doc-table",
                  documentName: "Sales.xlsx",
                  contentHash: "hash-table",
                  pageFrom: 1,
                  pageTo: 1,
                  location: { kind: "rows", sheet: "Sheet1", from: 1, to: 5 },
                  quote: "Total 100",
                  check: "found",
                },
              },
            ],
            versions: null,
            codeSha256: "a".repeat(64),
            ranAt: "2026-12-01T00:00:00.000Z",
            values: [],
            tables: [
              {
                key: { result: "summary" },
                label: "Summary",
                table: { columns: ["A"], rows: [["100"]], truncated: false },
                columns: [],
              },
            ],
          },
        ]);
      });
      const foundCitations = figureCitations(figFrag);
      expect(foundCitations?.map((c) => c.documentId)).toEqual(["doc-table", "doc-1"]);
      figFrag.delete(1, 1);
      expect(figureCitations(figFrag)?.map((c) => c.documentId)).toEqual(["doc-1"]);

      // Read-only Mind stays unloaded and returns its stored state bytes directly.
      const reader = createMindContent(db, now, () => {});
      const ro = reader.prepareOpen("editable", () => "read-only");
      expect(ro.access).toBe("read-only");
      expect(ro.state?.byteLength).toBeGreaterThan(0);
      expect(reader.isLoaded("editable")).toBe(false);
    } finally {
      db.close();
    }
  });

  // protects=batching coalesces edit and editSettings into one persisted pass and plain typing that inherits an existing check mark skips checkMarks retention; fails_when=every keystroke triggers check-evidence retention or batch splits writes
  test("batches edits with settings and skips checkMarks touch when typing only inherits an existing check mark", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const at = "2026-01-01T00:00:00.000Z";
    const touches: { figures: boolean; checkMarks: boolean }[] = [];
    const content = createMindContent(
      db,
      () => at,
      () => {},
      {
        persisted: (_mindId, touched) => touches.push({ ...touched }),
      },
    );
    try {
      db.run("INSERT INTO minds (id, created_at, updated_at) VALUES (?, ?, ?)", ["m1", at, at]);
      content.edit("m1", (blocks) => {
        const p = new Y.XmlElement("paragraph");
        const txt = new Y.XmlText("Berth four logged 120 calls.");
        p.insert(0, [txt]);
        blocks.push([p]);
      });
      touches.length = 0;

      // Batch edit + editSettings into one persisted notification with checkMarks: true.
      content.batch("m1", () => {
        content.edit("m1", (blocks) => {
          const p = blocks.get(0) as Y.XmlElement;
          const txt = p.get(0) as Y.XmlText;
          txt.format(0, 10, {
            [checkKeyOf("chk-1")]: { id: "chk-1", state: "supported", text: "Berth four" },
          });
        });
        content.editSettings("m1", (settings) => {
          settings.set("checkStamp", "v1");
        });
      });
      expect(touches).toHaveLength(1);
      expect(touches[0]?.checkMarks).toBe(true);
      touches.length = 0;

      // Typing at offset 5 inside the already-checked text inherits the same check mark: no new checkMarks touch.
      content.edit("m1", (blocks) => {
        const p = blocks.get(0) as Y.XmlElement;
        const txt = p.get(0) as Y.XmlText;
        txt.insert(5, "x");
      });
      expect(touches).toHaveLength(1);
      expect(touches[0]?.checkMarks).toBe(false);
    } finally {
      content.closeAll();
      db.close();
    }
  });
});
