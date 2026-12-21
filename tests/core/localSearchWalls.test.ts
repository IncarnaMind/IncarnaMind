import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  type Core,
  DATABASE_FILE,
  InvalidInputError,
  type PassageSearchPlace,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";

/** The example Documents the app ships. */
const EXAMPLES = resolve(__dirname, "../../resources/examples");

const FILES = [
  { name: "Lease.txt", contents: "The lease terms run for five years." },
  { name: "Tide.txt", contents: "The tide comes in twice a day." },
  { name: "Suggested.txt", contents: "The suggested wording is concise." },
];

/** Adds the files, each read and searchable. */
async function files(core: Core) {
  const sources = await createTempDataFolder();
  return addAndProcess(
    core,
    await Promise.all(FILES.map((file) => writeSourceFile(sources, file.name, file.contents))),
  );
}

const names = (found: readonly { documentName: string }[]) =>
  found.map((each) => each.documentName);

/** The Document a file made, by its name as the core shows it. */
function named(documents: readonly { id: string; name: string }[], wanted: string) {
  const found = documents.find((document) => document.name === wanted);
  if (!found) throw new Error(`No ${wanted} Document.`);
  return found;
}

/** Records a Question (and its Answer) in SQLite, as an earlier Conversation stores it. */
function seedAskedQuestion(
  dataDir: string,
  spec: { askedFromMindId: string | null; folderAskedIn?: string | null },
) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const conversationId = randomUUID();
    const questionId = randomUUID();
    const answerId = randomUUID();
    const at = "2026-03-01T10:00:00.000Z";
    db.run(
      `INSERT INTO conversations (id, title, auto_title, folder_id, created_at, updated_at)
       VALUES (?, '', 'Question', ?, ?, ?)`,
      [conversationId, spec.folderAskedIn || null, at, at],
    );
    db.run(
      `INSERT INTO conversation_messages (
         id, conversation_id, position, kind, text, asked_from_mind_id, folder_asked_in,
         created_at, updated_at
       ) VALUES (?, ?, 1, 'question', 'What does it say?', ?, ?, ?, ?)`,
      [questionId, conversationId, spec.askedFromMindId, spec.folderAskedIn ?? null, at, at],
    );
    db.run(
      `INSERT INTO conversation_messages (
         id, conversation_id, position, kind, question_id, text, status, created_at, updated_at
       ) VALUES (?, ?, 2, 'answer', ?, '', 'failed', ?, ?)`,
      [answerId, conversationId, questionId, at, at],
    );
    return { conversationId, questionId, answerId };
  } finally {
    db.close();
  }
}

describe("a search on this computer keeps to the Folder walls (#1934)", () => {
  test("reads a walled Folder's own work from inside it, and never the work outside", async () => {
    const core = startCore(await createTempDataFolder());
    const documents = await files(core);
    const wall = await core.createLibraryGroup({
      name: "Client work",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(named(documents, "Lease").id, wall.id);
    const inside = await core.createMind({ title: "Inside", folderId: wall.id });
    const outside = await core.createMind({ title: "Outside" });
    const from = (mindId: string) => ({ kind: "turn" as const, mindId, conversationId: null });

    expect(
      names(await core.searchPassages("lease", { mode: "keyword", place: from(inside.id) })),
    ).toEqual(["Lease"]);
    expect(await core.searchPassages("tide", { mode: "keyword", place: from(inside.id) })).toEqual(
      [],
    );
    expect(
      names(await core.searchPassages("tide", { mode: "keyword", place: from(outside.id) })),
    ).toEqual(["Tide"]);
    expect(
      await core.searchPassages("lease", { mode: "keyword", place: from(outside.id) }),
    ).toEqual([]);
    core.close();
  });

  test("a wall reads its sub-Folders, and a wall inside it stops there", async () => {
    const core = startCore(await createTempDataFolder());
    const documents = await files(core);
    const wall = await core.createLibraryGroup({
      name: "Client work",
      description: "",
      keepInside: true,
    });
    const drafts = await core.createLibraryGroup({
      name: "Drafts",
      description: "",
      parentId: wall.id,
    });
    const nested = await core.createLibraryGroup({
      name: "Nested work",
      description: "",
      parentId: wall.id,
      keepInside: true,
    });
    await core.assignDocumentGroup(named(documents, "Lease").id, wall.id);
    await core.assignDocumentGroup(named(documents, "Suggested").id, drafts.id);
    await core.assignDocumentGroup(named(documents, "Tide").id, nested.id);
    const from = (mindId: string) => ({ kind: "turn" as const, mindId, conversationId: null });
    const at = async (mindId: string, word: string) =>
      names(await core.searchPassages(word, { mode: "keyword", place: from(mindId) }));

    // The outer wall reads its own work and its ordinary sub-Folder's, never the nested wall's.
    const outer = await core.createMind({ title: "Outer", folderId: wall.id });
    expect(await at(outer.id, "lease")).toEqual(["Lease"]);
    expect(await at(outer.id, "suggested")).toEqual(["Suggested"]);
    expect(await at(outer.id, "tide")).toEqual([]);
    // The nested wall reads its own work only.
    const inner = await core.createMind({ title: "Inner", folderId: nested.id });
    expect(await at(inner.id, "tide")).toEqual(["Tide"]);
    expect(await at(inner.id, "lease")).toEqual([]);
    expect(await at(inner.id, "suggested")).toEqual([]);
    // Outside every wall, none of the three is read.
    const outside = await core.createMind({ title: "Outside" });
    expect(await at(outside.id, "lease")).toEqual([]);
    expect(await at(outside.id, "suggested")).toEqual([]);
    expect(await at(outside.id, "tide")).toEqual([]);
    core.close();
  });

  test("an asked Question reads its Note while it can, and the Folder recorded with it after", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const documents = await files(core);
    const wall = await core.createLibraryGroup({
      name: "Client work",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(named(documents, "Lease").id, wall.id);
    const inside = await core.createMind({ title: "Inside", folderId: wall.id });
    const outside = await core.createMind({ title: "Outside" });
    const qInside = seedAskedQuestion(dataDir, { askedFromMindId: inside.id, folderAskedIn: "" });
    const qOutside = seedAskedQuestion(dataDir, {
      askedFromMindId: outside.id,
      folderAskedIn: wall.id,
    });
    const at = async (questionId: string, word: string) =>
      names(
        await core.searchPassages(word, {
          mode: "keyword",
          place: { kind: "asked", questionId },
        }),
      );

    // Asked from the Note in the wall, recorded outside it: the Note is read, so only its wall.
    expect(await at(qInside.questionId, "lease")).toEqual(["Lease"]);
    expect(await at(qInside.questionId, "tide")).toEqual([]);

    // Asked from the Note outside, recorded inside: the Note is read, so never the wall.
    expect(await at(qOutside.questionId, "tide")).toEqual(["Tide"]);
    expect(await at(qOutside.questionId, "lease")).toEqual([]);

    // Once its Note is deleted, the Folder recorded with the Question decides.
    await core.deleteMind(outside.id);
    expect(await at(qOutside.questionId, "lease")).toEqual(["Lease"]);
    expect(await at(qOutside.questionId, "tide")).toEqual([]);
    core.close();
  });

  test("reads nothing when an asked Question's Folder wasn't recorded", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await files(core);
    const unrecorded = seedAskedQuestion(dataDir, {
      askedFromMindId: null,
      folderAskedIn: null,
    });
    expect(
      await core.searchPassages("tide", {
        mode: "keyword",
        place: { kind: "asked", questionId: unrecorded.questionId },
      }),
    ).toEqual([]);

    // Recorded as outside every wall, the same words read the Documents outside them.
    const open = seedAskedQuestion(dataDir, { askedFromMindId: null, folderAskedIn: "" });
    expect(
      names(
        await core.searchPassages("tide", {
          mode: "keyword",
          place: { kind: "asked", questionId: open.questionId },
        }),
      ),
    ).toEqual(["Tide"]);
    core.close();
  });

  test("a forged place cannot read another wall, and an unknown id reads nothing (#2451)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const documents = await files(core);
    const wallA = await core.createLibraryGroup({
      name: "Client A",
      description: "",
      keepInside: true,
    });
    const wallB = await core.createLibraryGroup({
      name: "Client B",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(named(documents, "Lease").id, wallA.id);
    await core.assignDocumentGroup(named(documents, "Suggested").id, wallB.id);
    const noteA = await core.createMind({ title: "Note A", folderId: wallA.id });
    const deletedA = await core.createMind({ title: "Deleted A", folderId: wallA.id });
    const qWallA = seedAskedQuestion(dataDir, {
      askedFromMindId: noteA.id,
      folderAskedIn: wallA.id,
    });
    const qDeletedA = seedAskedQuestion(dataDir, {
      askedFromMindId: deletedA.id,
      folderAskedIn: wallA.id,
    });
    const qOpen = seedAskedQuestion(dataDir, { askedFromMindId: null, folderAskedIn: "" });
    await core.deleteMind(deletedA.id);

    // Extra fields from the window naming another wall are ignored; only the recorded Question's wall is read.
    const forgedLive = {
      kind: "asked",
      questionId: qWallA.questionId,
      askedFrom: { mindId: noteA.id, deleted: true },
      folderAskedIn: wallB.id,
    } as unknown as PassageSearchPlace;
    expect(await core.searchPassages("suggested", { mode: "keyword", place: forgedLive })).toEqual(
      [],
    );
    expect(await core.searchPassages("tide", { mode: "keyword", place: forgedLive })).toEqual([]);
    expect(
      names(await core.searchPassages("lease", { mode: "keyword", place: forgedLive })),
    ).toEqual(["Lease"]);

    // Same when the Question's Note is deleted: forged folderAskedIn cannot redirect to wallB or outside.
    const forgedDeleted = {
      kind: "asked",
      questionId: qDeletedA.questionId,
      askedFrom: null,
      folderAskedIn: wallB.id,
    } as unknown as PassageSearchPlace;
    expect(
      await core.searchPassages("suggested", { mode: "keyword", place: forgedDeleted }),
    ).toEqual([]);
    expect(await core.searchPassages("tide", { mode: "keyword", place: forgedDeleted })).toEqual(
      [],
    );
    expect(
      names(await core.searchPassages("lease", { mode: "keyword", place: forgedDeleted })),
    ).toEqual(["Lease"]);

    // A Question recorded outside every wall cannot be widened into a wall through scope either.
    expect(
      await core.searchPassages("suggested", {
        mode: "keyword",
        scope: { folderIds: [wallB.id], tagIds: [], documentIds: [] },
        place: { kind: "asked", questionId: qOpen.questionId },
      }),
    ).toEqual([]);

    // An unknown id (with or without forged fields), an Answer's id, or a deleted conversation reads nothing.
    const unknown = {
      kind: "asked",
      questionId: "not-a-recorded-question",
      askedFrom: null,
      folderAskedIn: wallB.id,
    } as unknown as PassageSearchPlace;
    expect(await core.searchPassages("lease", { mode: "keyword", place: unknown })).toEqual([]);
    expect(await core.searchPassages("suggested", { mode: "keyword", place: unknown })).toEqual([]);
    expect(await core.searchPassages("tide", { mode: "keyword", place: unknown })).toEqual([]);
    expect(
      await core.searchPassages("lease", {
        mode: "keyword",
        place: { kind: "asked", questionId: qWallA.answerId },
      }),
    ).toEqual([]);

    await core.deleteConversation(qWallA.conversationId);
    expect(
      await core.searchPassages("lease", {
        mode: "keyword",
        place: { kind: "asked", questionId: qWallA.questionId },
      }),
    ).toEqual([]);

    // A fabricated place without a Question id is refused.
    const withoutId = {
      kind: "asked",
      askedFrom: { mindId: noteA.id, deleted: true },
      folderAskedIn: wallB.id,
    } as unknown as PassageSearchPlace;
    await expect(
      core.searchPassages("suggested", { mode: "keyword", place: withoutId }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.searchPassages("suggested", {
        mode: "keyword",
        place: { kind: "asked", questionId: "" },
      }),
    ).rejects.toThrow(InvalidInputError);
    core.close();
  });

  test("an example's own Note searches every Document, the User's included", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { paths: { dataDir, examples: EXAMPLES } });
    const examples = await core.createExamples();
    if (examples.mindId === null) throw new Error("No example Note.");
    await vi.waitFor(
      async () => {
        expect((await core.listDocuments()).length).toBeGreaterThan(0);
      },
      { timeout: 30_000 },
    );
    const sources = await createTempDataFolder();
    const [own] = await addAndProcess(core, [
      await writeSourceFile(sources, "Own tide.txt", "The tide comes in twice a day."),
    ]);
    if (!own) throw new Error("No own Document.");
    const found = await core.searchPassages("tide", {
      mode: "keyword",
      place: { kind: "turn", mindId: examples.mindId, conversationId: null },
    });
    expect(found.some((passage) => passage.documentId === own.id)).toBe(true);
    core.close();
  });
});
