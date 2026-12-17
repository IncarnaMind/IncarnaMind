import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import * as citations from "../../src/core/answers/citedVersions";
import { MIND_SETTINGS_FIELD, type NoteTurnEvent } from "../../src/core/api";
import { hashBytes } from "../../src/core/documents/files";
import * as proposalMerge from "../../src/core/proposals/merge";
import { openDatabase } from "../../src/core/storage";
import * as mindQueries from "../../src/core/versions/mindQueries";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore, tickingClock } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

const deckBytes = new Uint8Array(
  pptxOf({
    slides: [
      {
        shapes: sp({
          id: 3,
          name: "Body",
          spPr: xfrm(0, 0, 4572000, 914400),
          body: txBody("<a:p><a:r><a:t>Harbour</a:t></a:r></a:p>"),
        }),
      },
    ],
    parts: [
      {
        name: "_rels/.rels",
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
      },
    ],
  }),
);

describe("version-list follow-ups", () => {
  const closers: Array<() => void> = [];
  beforeAll(async () => {
    await buildAgentShim();
  });
  afterEach(() => {
    while (closers.length) closers.pop()?.();
    vi.restoreAllMocks();
  });

  async function deck() {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir);
    closers.push(() => core.close());
    const path = join(sources, "Deck.pptx");
    await writeFile(path, deckBytes);
    const [doc] = await addAndProcess(core, [path]);
    if (!doc) throw new Error("Deck not added");
    return { core, doc, dataDir };
  }

  test.each([
    ["2026-12-01T10:00:00.000Z", "2026-12-01T10:00:01.000Z"],
    ["2026-12-01T10:00:01.000Z", "2026-12-01T10:00:01.000Z"],
  ])("a kept deck keeps the maker at its own time (%s)", async (madeAt, keptAt) => {
    const { core, doc, dataDir } = await deck();
    const hash = hashBytes(new Uint8Array([2, 3, 4]));
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.run(
        `INSERT INTO deck_kept (id, document_id, file, content_hash, size, first, created_at, updated_at)
              VALUES ('kept-old', ?, 'kept.pptx', ?, 3, 0, ?, ?)`,
        [doc.id, hash, keptAt, keptAt],
      );
      db.run(
        `INSERT INTO deck_version_actors (id, document_id, content_hash, actor_kind, agent, created_at, updated_at)
              VALUES ('made-old', ?, ?, 'ai', 'First AI', ?, ?)`,
        [doc.id, hash, madeAt, madeAt],
      );
      db.run(
        `INSERT INTO deck_version_actors (id, document_id, content_hash, actor_kind, agent, created_at, updated_at)
              VALUES ('made-later', ?, ?, 'ai', 'Second AI', '2026-12-01T10:00:02.000Z', '2026-12-01T10:00:02.000Z')`,
        [doc.id, hash],
      );
    } finally {
      db.close();
    }
    const list = await core.listVersions({ kind: "document", id: doc.id });
    expect(list.versions.find((v) => v.id === "kept:kept-old")?.actor).toMatchObject({
      kind: "ai",
      agent: "First AI",
    });
  });

  test("merges handed and kept deck history without reordering either history", async () => {
    const { core, doc, dataDir } = await deck();
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({ name: "Example AI", client: "claude-code" });
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const rows = [
        ["k1", "2026-12-01T10:00:01.000Z", 1],
        ["k2", "2026-12-01T10:00:04.000Z", 2],
        ["k3", "2026-12-01T10:00:03.000Z", 3],
      ] as const;
      for (const [id, at, byte] of rows) {
        db.run(
          `INSERT INTO deck_kept (id, document_id, file, content_hash, size, first, created_at, updated_at)
                VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
          [id, doc.id, `${id}.pptx`, hashBytes(new Uint8Array([byte])), at, at],
        );
      }
      db.run(
        `INSERT INTO deck_version_actors (id, document_id, content_hash, actor_kind, restored_from_id, created_at, updated_at)
         VALUES ('restored', ?, ?, 'restore', 'k2', '2026-12-01T10:00:03.000Z', '2026-12-01T10:00:03.000Z')`,
        [doc.id, hashBytes(new Uint8Array([3]))],
      );
      db.run(
        `INSERT INTO agent_files (id, pairing_id, agent, title, path, kind, document_id, created_at, updated_at)
              VALUES ('handed', ?, 'Example AI', 'Deck', ?, 'pptx', ?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`,
        [pairing.id, doc.path, doc.id],
      );
      for (const [number, at] of [
        [1, "2026-12-01T10:00:02.000Z"],
        [2, "2026-12-01T10:00:07.000Z"],
      ] as const) {
        db.run(
          `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent, created_at, updated_at)
                VALUES (?, 'handed', ?, ?, 1, ?, 'Example AI', ?, ?)`,
          [
            `h${number}`,
            number,
            hashBytes(new Uint8Array([number + 10])),
            `h${number}.pptx`,
            at,
            at,
          ],
        );
      }
    } finally {
      db.close();
    }
    const list = await core.listVersions({ kind: "document", id: doc.id });
    expect(list.versions.map((v) => v.id)).toEqual([
      "current",
      "v2",
      "kept:k3",
      "kept:k2",
      "v1",
      "kept:k1",
    ]);
    expect(list.versions.map((v) => v.number)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(list.versions.find((v) => v.id === "kept:k3")?.actor).toMatchObject({
      kind: "restore",
      fromNumber: 3,
    });
  });

  test("a kept deck remains a user version after put-back, undo and another put-back", async () => {
    const { core, doc, dataDir } = await deck();
    const edit = async (text: string) => {
      const live = (await core.listDocuments()).find((item) => item.id === doc.id);
      if (!live) throw new Error("Deck not found");
      const result = await core.editDeck({
        documentId: doc.id,
        sittingId: null,
        shown: live.contentHash,
        viewer: "test",
        edits: [
          {
            kind: "text",
            slide: 1,
            shape: "3",
            paragraphs: [{ source: 0, runs: [{ source: { paragraph: 0, run: 0 }, text }] }],
          },
        ],
      });
      if (result.kind !== "saved") throw new Error("Deck edit did not save");
      await vi.waitFor(async () =>
        expect((await core.listDocuments()).find((item) => item.id === doc.id)?.contentHash).toBe(
          result.contentHash,
        ),
      );
      await core.closeDeckSitting(result.sittingId);
      return result.contentHash;
    };
    const keptHash = await edit("The second state");
    const latestHash = await edit("The third state");
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    let keptId: string;
    try {
      const row = db.get<{ id: string }>(
        "SELECT id FROM deck_kept WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL",
        [doc.id, keptHash],
      );
      if (!row) throw new Error("Second state was not kept");
      keptId = `kept:${row.id}`;
    } finally {
      db.close();
    }
    const restored = await core.putBackVersion({ kind: "document", id: doc.id }, keptId, {
      expectedHash: latestHash,
    });
    expect(hashBytes(await readFile(doc.path))).toBe(keptHash);
    await core.putBackVersion({ kind: "document", id: doc.id }, restored.beforeVersionId, {
      expectedHash: keptHash,
    });
    expect(hashBytes(await readFile(doc.path))).toBe(latestHash);
    const afterUndo = await core.listVersions({ kind: "document", id: doc.id });
    expect(afterUndo.versions.find((v) => v.id === keptId)?.actor.kind).toBe("user");
    const again = await core.putBackVersion({ kind: "document", id: doc.id }, keptId, {
      expectedHash: latestHash,
    });
    expect(hashBytes(await readFile(doc.path))).toBe(keptHash);
    await core.putBackVersion({ kind: "document", id: doc.id }, again.beforeVersionId, {
      expectedHash: keptHash,
    });
    expect(hashBytes(await readFile(doc.path))).toBe(latestHash);
  }, 30_000);

  test("putting back an unnumbered autosave names its own time while it remains", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T09:00:00.000Z") });
    closers.push(() => core.close());
    const mind = await core.createMind({ title: "Draft" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("First")]);
    await client.settled();
    const first = await core.saveCheckpoint(mind.id, "idle");
    writeMind(client, [note("Second")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");
    writeMind(client, [note("Third")]);
    await client.settled();
    const before = await core.listVersions({ kind: "mind", id: mind.id });
    expect(before.versions.find((v) => v.id === first.id)?.number).toBeNull();
    const restored = await core.putBackVersion({ kind: "mind", id: mind.id }, first.id);
    const after = await core.listVersions({ kind: "mind", id: mind.id });
    expect(after.versions[0]?.actor).toMatchObject({
      kind: "restore",
      fromAutosaveAt: first.createdAt,
    });
    const restoredId = after.versions[0]?.id;
    if (!restoredId) throw new Error("Restored version not found");
    await core.renameVersion({ kind: "mind", id: mind.id }, first.id, "Kept");
    const renamed = await core.listVersions({ kind: "mind", id: mind.id });
    expect(renamed.versions.find((v) => v.id === restoredId)?.actor).toMatchObject({
      kind: "restore",
      fromAutosaveAt: first.createdAt,
    });
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.run("UPDATE mind_checkpoints SET deleted_at = ? WHERE id = ?", [
        "2026-12-07T00:00:00.000Z",
        first.id,
      ]);
    } finally {
      db.close();
    }
    const without = await core.listVersions({ kind: "mind", id: mind.id });
    expect(without.versions[0]?.actor).toMatchObject({ kind: "restore", fromAutosaveAt: null });
    await core.putBackVersion({ kind: "mind", id: mind.id }, restored.beforeVersionId);
    expect(readMind(client).textContent).toContain("Third");
    await core.putBackVersion({ kind: "mind", id: mind.id }, restoredId);
    expect(readMind(client).textContent).toContain("First");
  });

  test("a Note with no saved versions lists only its current state", async () => {
    const core = startCore(await createTempDataFolder());
    closers.push(() => core.close());
    const mind = await core.createMind({ title: "New Note" });
    const list = await core.listVersions({ kind: "mind", id: mind.id });
    expect(list.versions).toMatchObject([
      { id: "current", current: true, actor: { kind: "user" } },
    ]);
  });

  test("counts work for fifty document versions and twenty open Notes", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T09:00:00.000Z") });
    closers.push(() => core.close());
    const path = join(sources, "Report.md");
    await writeFile(path, "A report.");
    const [doc] = await addAndProcess(core, [path]);
    if (!doc) throw new Error("Document not added");
    const notes = [];
    for (let n = 0; n < 20; n++) {
      const mind = await core.createMind({ title: `Note ${n}` });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(`Text ${n}`)]);
      await client.settled();
      notes.push({ mind, client });
    }
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      for (let n = 0; n < 49; n++) {
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, text, created_at, updated_at)
                VALUES (?, ?, ?, 1, 'A report.', ?, ?)`,
          [
            `page-${n}`,
            doc.id,
            `hash-${n}`,
            "2026-12-01T00:00:00.000Z",
            "2026-12-01T00:00:00.000Z",
          ],
        );
      }
    } finally {
      db.close();
    }
    const reads = vi.spyOn(citations, "eachCitation");
    const listed = await core.listVersions({ kind: "document", id: doc.id });
    expect(listed.versions).toHaveLength(50);
    expect(reads).toHaveBeenCalledTimes(20);
    reads.mockClear();
    await core.listVersions({ kind: "document", id: doc.id });
    expect(reads).toHaveBeenCalledTimes(20);
    reads.mockRestore();

    const target = notes[0];
    if (!target) throw new Error("Note not created");
    for (let n = 0; n < 50; n++) {
      writeMind(target.client, [note(`Version ${n}`)]);
      await target.client.settled();
      await core.saveCheckpoint(target.mind.id, "accept");
    }
    const { pairing } = await core.connectAgent({ name: "Example AI", client: "claude-code" });
    const db2 = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const checkpoint = db2.get<{ id: string; data: Uint8Array }>(
        "SELECT id, data FROM mind_checkpoints WHERE mind_id = ? ORDER BY created_at LIMIT 1",
        [target.mind.id],
      );
      if (!checkpoint) throw new Error("Checkpoint not found");
      db2.run(
        `INSERT INTO ai_outputs (id, kind, target_id, title, pairing_id, agent, snapshot, created_at, updated_at)
               VALUES ('legacy-output', 'note', ?, 'Note', ?, 'Example AI', ?, ?, ?)`,
        [
          target.mind.id,
          pairing.id,
          checkpoint.data,
          "2026-12-01T00:00:00.000Z",
          "2026-12-01T00:00:00.000Z",
        ],
      );
    } finally {
      db2.close();
    }
    const decodes = vi.spyOn(mindQueries, "writtenFingerprint");
    await core.listVersions({ kind: "mind", id: target.mind.id });
    expect(decodes).toHaveBeenCalledTimes(51);
    decodes.mockClear();
    await core.listVersions({ kind: "mind", id: target.mind.id });
    expect(decodes).toHaveBeenCalledTimes(1);
    decodes.mockClear();
    const noteVersions = await core.listVersions({ kind: "mind", id: target.mind.id });
    const oldest = noteVersions.versions.at(-1);
    if (!oldest) throw new Error("Version not found");
    await core.renameVersion({ kind: "mind", id: target.mind.id }, oldest.id, "Earlier");
    decodes.mockClear();
    await core.listVersions({ kind: "mind", id: target.mind.id });
    expect(decodes).toHaveBeenCalledTimes(2);
    decodes.mockRestore();
  }, 30_000);

  test("an AI turn keeps the pre-change autosave for good without an extra checkpoint", async () => {
    let now = Date.parse("2026-10-06T09:00:00.000Z");
    let change = false;
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      purge: async () => true,
      async run(request) {
        request.started?.();
        if (change) {
          const agent = await connectLegacyAgent(request.server);
          try {
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const read = (await agent.callTool({
              name: "read_mind",
              arguments: { mindId, named: true },
            })) as { structuredContent?: { version: string; markdown: string } };
            const paragraph = read.structuredContent?.markdown.match(/¶\d+/)?.[0];
            expect(paragraph).toBeTruthy();
            const result = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: read.structuredContent?.version,
                changes: [
                  {
                    paragraph,
                    text: "Original text has fifteen words and makes the boat leave late in the morning for the harbour.",
                  },
                ],
              },
            })) as { isError?: boolean };
            expect(result.isError).not.toBe(true);
          } finally {
            await agent.close();
          }
        }
        return { kind: "finished", reply: "Done." };
      },
    };
    const started = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false, now: () => new Date(now++) },
      { modelSetUp: false },
    );
    const { core } = started;
    closers.push(() => core.close());
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });
    await core.setAgentsEnabled(true);
    const folder = await core.createLibraryGroup({ name: "Drafts", description: "" });
    await core.connectAgent({
      name: "Example AI",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Draft", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      note(
        "Original text has fifteen words and makes the boat leave early in the morning for the harbour.",
      ),
    ]);
    client.doc.getMap("fixtureMetadata").set("value", { first: 1, second: 2 });
    await client.settled();
    const autosave = await core.saveCheckpoint(mind.id, "idle");
    const ends: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => {
      if (event.state !== "working") ends.push(event);
    });
    expect(await core.askInNote({ mindId: mind.id, words: "Just answer" })).toMatchObject({
      kind: "started",
    });
    await vi.waitFor(() => expect(ends).toHaveLength(1), { timeout: 5000 });
    let versions = await core.listVersions({ kind: "mind", id: mind.id });
    expect(versions.versions).toHaveLength(1);
    expect(versions.versions[0]?.actor.kind).toBe("user");
    expect((await core.listCheckpoints(mind.id)).checkpoints.map((v) => v.id)).toEqual([
      autosave.id,
    ]);
    change = true;
    expect(
      await core.askInNote({
        mindId: mind.id,
        words: "Rewrite",
      }),
    ).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(ends).toHaveLength(2), { timeout: 5000 });
    const completed = ends[1];
    if (!completed) throw new Error("Turn did not finish");
    expect(completed.applied.length).toBeGreaterThan(0);
    expect((await core.listCheckpoints(mind.id)).checkpoints.map((v) => v.id)).toEqual([
      autosave.id,
    ]);
    client.doc.getMap(MIND_SETTINGS_FIELD).set("model", "fixture-model");
    client.doc.getMap("fixtureMetadata").set("value", { second: 2, first: 1 });
    await client.settled();
    const changed: string[] = [];
    core.on("checkpoints.changed", (event) => changed.push(event.mindId));
    const decoded = vi.spyOn(proposalMerge, "docOf");
    await core.applyAskedChanges({
      answerId: completed.turnId,
      mindId: mind.id,
      requests: completed.applied.map((each) => each.request),
    });
    expect(decoded).toHaveBeenCalledTimes(2);
    decoded.mockRestore();
    expect(changed).toContain(mind.id);
    await client.settled();
    expect(readMind(client).textContent).toContain("leave late");
    expect((await core.listCheckpoints(mind.id)).checkpoints.map((v) => v.id)).toEqual([
      autosave.id,
    ]);
    expect((await core.listCheckpoints(mind.id)).checkpoints[0]).toMatchObject({
      id: autosave.id,
      reason: "accept",
    });
    versions = await core.listVersions({ kind: "mind", id: mind.id });
    expect(versions.versions[0]?.actor.kind).toBe("ai");
    expect(versions.versions.find((v) => v.id === autosave.id)?.actor.kind).toBe("user");
    writeMind(client, [note("Later user change")]);
    await client.settled();
    versions = await core.listVersions({ kind: "mind", id: mind.id });
    const aiVersion = versions.versions.find((v) => v.actor.kind === "ai");
    if (!aiVersion) throw new Error("AI version was lost");
    const restored = await core.putBackVersion({ kind: "mind", id: mind.id }, aiVersion.id);
    expect(readMind(client).textContent).toContain("leave late");
    await core.putBackVersion({ kind: "mind", id: mind.id }, restored.beforeVersionId);
    expect(readMind(client).textContent).toContain("Later user change");
    const unsaved =
      "Original text has fifteen words and makes the boat leave early in the morning for the harbour, under rain.";
    writeMind(client, [note(unsaved)]);
    await client.settled();
    expect(await core.askInNote({ mindId: mind.id, words: "Rewrite again" })).toMatchObject({
      kind: "started",
    });
    await vi.waitFor(() => expect(ends).toHaveLength(3), { timeout: 5000 });
    const another = ends[2];
    if (!another || another.applied.length === 0) throw new Error("No change was proposed");
    await core.applyAskedChanges({
      answerId: another.turnId,
      mindId: mind.id,
      requests: another.applied.map((each) => each.request),
    });
    await client.settled();
    const savedBefore = (await core.listCheckpoints(mind.id)).checkpoints.find(
      (cp) => cp.reason === "accept",
    );
    if (!savedBefore) throw new Error("The unsaved change was not kept");
    await core.putBackVersion({ kind: "mind", id: mind.id }, savedBefore.id);
    expect(readMind(client).textContent).toContain("under rain");
    now += 5 * 60 * 1000;
    writeMind(client, [note("A later autosave in the same hour.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");
    now += 100 * 24 * 60 * 60 * 1000;
    writeMind(client, [note("A much later autosave.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");
    versions = await core.listVersions({ kind: "mind", id: mind.id });
    expect(versions.versions.find((v) => v.id === autosave.id)?.actor.kind).toBe("user");
    await core.putBackVersion({ kind: "mind", id: mind.id }, autosave.id);
    expect(readMind(client).textContent).toContain("leave early");
  }, 30_000);
});
