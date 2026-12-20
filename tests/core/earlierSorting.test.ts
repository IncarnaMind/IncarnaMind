/**
 * A data folder an earlier version sorted and tagged opens as it is (#4672): what sorting stored
 * stays in the database, and none of it stops the Library, a Document or the Privacy page from
 * being read.
 */
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { mindScopeOf } from "../../src/shared/mindScope";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { seedDocumentTag, seedTag } from "../helpers/tags";

const AT = "2026-11-01T09:00:00.000Z";
const SERVICE = "https://api.anthropic.com";

// protects=a User who sorted and tagged with an earlier version opens the app after the sorting engine is removed and finds their Folders, filed Documents and Tags as they left them; fails_when=a stored sorting status, setting, Suggestion or consent row makes the core throw on start or on a read, or removing the engine drops or rewrites one of those rows; no_claim=what the interface shows for a Document sorting never finished
test("what an earlier version's sorting stored is kept, and the Library opens with it", async () => {
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir);
  const sources = await createSourceFolder();
  const [filed, waiting, failed] = await addAndProcess(first, [
    await writeSourceFile(sources, "Lease.md", "# Lease\n\nThe lease runs for five years.\n"),
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nThe tide table is yearly.\n"),
    await writeSourceFile(sources, "Budget.md", "# Budget\n\nThe budget is 40,000 EUR.\n"),
  ]);
  if (!filed || !waiting || !failed) throw new Error("Three Documents were not added.");
  const folder = await first.createLibraryGroup({ name: "Property", description: "Leases." });
  const tag = seedTag(dataDir, {
    name: "Harbour lease",
    description: "The harbour's leases.",
  });
  seedDocumentTag(dataDir, filed.id, tag.id);
  const tagScope = { folderIds: [], tagIds: [tag.id], documentIds: [] };
  const note = await first.createMind({
    title: "Harbour notes",
    folderId: folder.id,
    scope: tagScope,
  });
  first.close();

  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const assign = (id: string, documentId: string, groupId: string | null, status: string) => {
      db.run("UPDATE document_groups SET deleted_at = ? WHERE document_id = ?", [AT, documentId]);
      db.run(
        "INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, error_kind, error_message, created_at, updated_at, filed_at, classification_model) VALUES (?, ?, ?, 'automatic', ?, NULL, ?, ?, ?, ?, ?, ?, ?)",
        [
          id,
          documentId,
          groupId,
          status,
          `request-${id}`,
          status === "failed" ? "rate-limit" : null,
          status === "failed" ? "Too many requests" : null,
          AT,
          AT,
          groupId ? AT : null,
          JSON.stringify({ kind: "chat", modelId: "claude-haiku-5-5" }),
        ],
      );
    };
    assign("g1", filed.id, folder.id, "classified");
    assign("g2", waiting.id, null, "classifying");
    assign("g3", failed.id, null, "failed");
    db.run("UPDATE documents SET tagging_status = 'tagged' WHERE id = ?", [filed.id]);
    db.run("UPDATE documents SET tagging_status = 'tagging' WHERE id = ?", [waiting.id]);
    db.run(
      "UPDATE documents SET tagging_status = 'failed', tagging_error_kind = 'rate-limit', tagging_error_message = 'Too many requests' WHERE id = ?",
      [failed.id],
    );
    db.run("UPDATE device_settings SET deleted_at = ? WHERE key = 'library'", [AT]);
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES ('s1', 'library', ?, ?, ?)",
      [
        JSON.stringify({
          classifier: { kind: "decision", host: "openrouter", modelId: "decider-v1.2" },
          automatic: true,
          automaticSince: { [SERVICE]: AT },
          taggingStopped: [folder.id, null],
          scanImages: true,
        }),
        AT,
        AT,
      ],
    );
    for (const [id, flow] of [
      ["c1", "tagging"],
      ["c2", "classification"],
      ["c3", "scan-images"],
    ] as const) {
      db.run(
        "INSERT INTO data_flow_consents (id, flow, service_id, service_name, decision, data_kinds, created_at, updated_at) VALUES (?, ?, ?, 'Anthropic', 'accepted', ?, ?, ?)",
        [id, flow, SERVICE, JSON.stringify(["tags", "groups", "document-excerpts"]), AT, AT],
      );
    }
    db.run(
      "INSERT INTO organize_review_items (id, document_id, placement, group_id, origin, created_at, updated_at) VALUES ('r1', ?, 'folder', ?, 'organize', ?, ?)",
      [waiting.id, folder.id, AT, AT],
    );
    db.run(
      "INSERT INTO organize_review_tags (id, item_id, tag_id, name, description, created_at, updated_at) VALUES ('t1', 'r1', ?, 'Harbour lease', '', ?, ?)",
      [tag.id, AT, AT],
    );
    db.run(
      "INSERT INTO agent_pairings (id, name, folder_ids, client, propose, share_tag_names, created_at, updated_at) VALUES ('p1', 'Earlier agent', '[\"all\"]', 'claude-code', 0, 0, ?, ?)",
      [AT, AT],
    );
    db.run(
      "INSERT INTO conversations (id, title, auto_title, folder_id, created_at, updated_at, deleted_at) VALUES ('conv-tag-1', 'Lease questions', 'How long is the lease?', ?, ?, ?, NULL)",
      [folder.id, AT, AT],
    );
    const convRow = db.get<{ seq: number }>(
      "SELECT seq FROM conversations WHERE id = 'conv-tag-1'",
    );
    if (convRow) {
      db.run("INSERT INTO conversations_fts (rowid, text) VALUES (?, ?)", [
        BigInt(convRow.seq),
        "Lease questions",
      ]);
    }
    db.run(
      `INSERT INTO conversation_messages (
         id, conversation_id, position, kind, text, asked_from_mind_id, folder_asked_in,
         focus, scope, provider_id, model_id, quotes, created_at, updated_at
       ) VALUES ('q-tag-1', 'conv-tag-1', 1, 'question', 'How long is the lease?', ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)`,
      [note.id, folder.id, JSON.stringify(tagScope), AT, AT],
    );
    db.run(
      `INSERT INTO conversation_messages (
         id, conversation_id, position, kind, question_id, text, provider_id, model_id,
         status, citations, figures, analyses, tool_calls, steps, created_at, updated_at
       ) VALUES ('a-tag-1', 'conv-tag-1', 2, 'answer', 'q-tag-1', 'Five years.', NULL, NULL, 'done', '[]', '[]', '[]', '[]', NULL, ?, ?)`,
      [AT, AT],
    );
  } finally {
    db.close();
  }

  const core = startCore(dataDir);
  const library = await core.getLibrary();
  expect(library.groups.map((group) => group.name)).toEqual(["Property"]);
  expect(
    library.assignments.map(({ documentId, groupId, source }) => ({ documentId, groupId, source })),
  ).toEqual(
    expect.arrayContaining([
      { documentId: filed.id, groupId: folder.id, source: "automatic" },
      { documentId: waiting.id, groupId: null, source: "automatic" },
      { documentId: failed.id, groupId: null, source: "automatic" },
    ]),
  );

  const documents = await core.listDocuments();
  expect(documents.map((document) => document.name).sort()).toEqual(["Budget", "Lease", "Tides"]);
  expect(
    documents.find((document) => document.id === filed.id)?.tags.map((each) => each.tagId),
  ).toEqual([tag.id]);
  expect((await core.listTags()).map((each) => each.name)).toContain("Harbour lease");

  const minds = await core.listMinds();
  expect(minds.map((each) => each.title)).toContain("Harbour notes");
  const openedNote = await connectToMind(core, note.id);
  expect(mindScopeOf(openedNote.doc)).toEqual(tagScope);

  const conversations = await core.listConversations();
  expect(conversations.map((each) => each.id)).toContain("conv-tag-1");
  const conversation = await core.getConversation("conv-tag-1");
  expect(conversation?.messages).toHaveLength(2);
  const asked = conversation?.messages[0];
  expect(asked?.kind).toBe("question");
  if (asked?.kind === "question") {
    expect(asked.scope).toEqual(tagScope);
  }

  const flows = (await core.listDataFlows()).map((each) => each.flow.id);
  expect(flows).not.toContain("tagging");
  expect(flows).not.toContain("classification");
  expect(flows).not.toContain("scan-images");

  const pairing = (await core.getAgents()).pairings.find((each) => each.id === "p1");
  expect(pairing).toMatchObject({ id: "p1", name: "Earlier agent", propose: false });
  expect("tagNamesNotShared" in (pairing ?? {})).toBe(false);

  // A hand filing still works on a Document sorting never finished.
  await core.moveToFolder({ documentIds: [waiting.id], folderId: folder.id });
  const placeOf = async (documentId: string) => {
    const found = (await core.getLibrary()).assignments.find(
      (each) => each.documentId === documentId,
    );
    return found && { groupId: found.groupId, source: found.source };
  };
  expect(await placeOf(waiting.id)).toEqual({ groupId: folder.id, source: "user" });

  // Undo puts a Document back where sorting had left it, one that sorting failed on too.
  const moved = await core.moveToFolder({ documentIds: [failed.id], folderId: folder.id });
  const change = moved.documents[0]?.change;
  expect(change?.before.assignment).toMatchObject({ groupId: null, source: "automatic" });
  await core.restoreAssignment(failed.id, change?.before as never, change?.after as never);
  expect(await placeOf(failed.id)).toEqual({ groupId: null, source: "automatic" });

  // So does a change an earlier version kept, which still names sorting's state of the row.
  const again = await core.moveToFolder({ documentIds: [failed.id], folderId: folder.id });
  const kept = again.documents[0]?.change;
  const withSortingState = (
    assignment: object | null | undefined,
    state: { status: string; error: object | null; model: object | null },
  ) => ({ assignment: assignment && { ...assignment, ...state } });
  await core.restoreAssignment(
    failed.id,
    withSortingState(kept?.before.assignment, {
      status: "failed",
      error: { kind: "rate-limit", message: "Too many requests" },
      model: { id: "claude-haiku-5-5", images: false, reason: "text" },
    }) as never,
    withSortingState(kept?.after.assignment, {
      status: "classified",
      error: null,
      model: null,
    }) as never,
  );
  expect(await placeOf(failed.id)).toEqual({ groupId: null, source: "automatic" });
  core.close();

  const count = (sql: string) => queryDatabase<{ n: number }>(dataDir, sql)[0]?.n;
  expect(
    count(
      "SELECT count(*) AS n FROM data_flow_consents WHERE flow IN ('tagging', 'classification', 'scan-images') AND deleted_at IS NULL",
    ),
  ).toBe(3);
  expect(count("SELECT count(*) AS n FROM organize_review_items WHERE deleted_at IS NULL")).toBe(1);
  expect(count("SELECT count(*) AS n FROM organize_review_tags WHERE deleted_at IS NULL")).toBe(1);
  expect(
    queryDatabase<{ value: string }>(
      dataDir,
      "SELECT value FROM device_settings WHERE key = 'library' AND deleted_at IS NULL",
    ).map((row) => JSON.parse(row.value) as Record<string, unknown>),
  ).toEqual([expect.objectContaining({ automatic: true, scanImages: true })]);
});
