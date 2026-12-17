/**
 * A large copy that a program holds open is not replaced on Windows, and its earlier version stays
 * (#4392). Its Document stays tracked, so a copy taken out of reach afterwards still goes.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { createConversationFilesSync } from "../../src/core/agents/conversationFilesSync";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { setMindScope } from "../../src/shared/mindScope";
import { startConversationFilesCore } from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";

/** The copy whose replacing is refused, as Windows refuses it while a program holds it open. */
const refusing = vi.hoisted(() => ({ name: null as string | null, refused: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof actual.rename = async (from, to) => {
    if (refusing.name !== null && String(to).split(/[\\/]/).pop() === refusing.name) {
      refusing.refused += 1;
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), {
        code: "EPERM",
      });
    }
    return actual.rename(from, to);
  };
  return { ...actual, rename, default: { ...actual, rename } };
});

/** Another version of the Document's text, each Unit changed, as a re-read of its file keeps it. */
function newVersion(dataDir: string, documentId: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const hash = `changed-${randomUUID()}`;
  const nextIso = new Date(Date.now() + 1000).toISOString();
  try {
    db.transaction(() => {
      db.run("UPDATE documents SET content_hash = ?, updated_at = ? WHERE id = ?", [
        hash,
        nextIso,
        documentId,
      ]);
      db.run(
        "UPDATE document_pages SET content_hash = ?, text = 'v2 ' || text, updated_at = ? WHERE document_id = ?",
        [hash, nextIso, documentId],
      );
    });
  } finally {
    db.close();
  }
}

async function copiesNamed(dir: string, name: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((each) => each.isFile() && each.name === name)
    .map((each) => join(each.parentPath, each.name));
}

describe("a large copy a program holds open (#4392)", { timeout: 120_000 }, () => {
  // protects=a copy whose earlier version stayed because its replacing was refused is still removed once its Folder is no longer shared (#4392); fails_when=the earlier copy stays readable after the Folder leaves reach
  it("is removed when its Folder is no longer shared", async () => {
    const env = await startConversationFilesCore();
    const library = await buildSyntheticLibrary(
      env.core,
      env.dataDir,
      await createTempDataFolder(),
      4,
      2,
      [3 * 1024 * 1024, 2_000, 2_000, 2_000],
    );
    const [taken, kept] = library.folderIds;
    const large = library.documentIds[0];
    if (!taken || !kept || !large) throw new Error("Expected two Folders and a Document");
    await env.core.updateAgent(env.pairing.id, { folderIds: [taken, kept] });
    const asking = await env.core.createMind({ title: "Asking", folderId: kept });
    const client = await connectToMind(env.core, asking.id);
    setMindScope(client.doc, { folderIds: [taken, kept], documentIds: [], tagIds: [] });
    await client.settled();
    client.doc.destroy();

    await env.core.typedInNote({ mindId: asking.id, conversationId: null });
    expect(await copiesNamed(env.conversationsDir, "Report-0.txt")).toHaveLength(1);

    newVersion(env.dataDir, large);
    refusing.name = "Report-0.txt";
    try {
      await env.core.typedInNote({ mindId: asking.id, conversationId: null });
    } finally {
      refusing.name = null;
    }
    expect(refusing.refused, "the new version's replacing was refused").toBeGreaterThan(0);
    expect(await copiesNamed(env.conversationsDir, "Report-0.txt")).toHaveLength(1);

    await env.core.updateAgent(env.pairing.id, { folderIds: [kept] });
    await vi.waitFor(
      async () => expect(await copiesNamed(env.conversationsDir, "Report-0.txt")).toEqual([]),
      { timeout: 10_000, interval: 50 },
    );
    expect(await copiesNamed(env.conversationsDir, "报告-1.txt")).toHaveLength(1);
  });

  // protects=while a copy's earlier version stays on disk, the conversation's lookups give that version, the one its text is, and the next layout writes the new one (#4392); fails_when=a lookup gives the version planned while the file on disk holds the one before
  it("is looked up as the version it holds till the next layout writes it", async () => {
    const convDir = await createTempDataFolder();
    const store = createConversationFilesStore({
      folderOf: async (key) => {
        const dir = join(convDir, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      conversationsRoot: () => convDir,
      stateFile: join(await createTempDataFolder(), "state.json"),
    });
    const version = { hash: "hash-a", text: "a".repeat(1_200_000) };
    const sync = createConversationFilesSync({
      store,
      reach: () => ({
        nothingShared: false,
        documentIds: new Set(["doc-a"]),
        mindIds: new Set<string>(),
        notSharedCount: 0,
      }),
      folders: () => [{ id: "f1", name: "Finance", parentId: null }],
      documents: () => [
        {
          id: "doc-a",
          name: "Report",
          kind: "pdf" as const,
          folderId: "f1",
          contentHash: version.hash,
          updatedAt: "2026-12-15T00:00:00.000Z",
          status: "ready" as const,
          fileStatus: "available" as const,
          failureReason: null,
        },
      ],
      minds: () => [],
      readUnits: () => [{ page: 1, kind: "page", text: version.text, label: null, anchors: null }],
      readNoteText: () => "",
    });
    const path = "library/Finance/Report.txt";
    const onDisk = async () => readFile(join(convDir, "conv-1", path), "utf8");

    await sync.prepare("conv-1", "p1", "m1");
    expect(sync.lookup("conv-1", path)).toMatchObject({ contentHash: "hash-a" });

    version.hash = "hash-b";
    version.text = "b".repeat(1_200_000);
    refusing.name = "Report.txt";
    try {
      await sync.prepare("conv-1", "p1", "m1");
    } finally {
      refusing.name = null;
    }
    expect(await onDisk()).toContain("aaaa");
    expect(sync.lookup("conv-1", path)).toMatchObject({ contentHash: "hash-a" });
    expect(sync.fileOf("conv-1", "doc-a")).toBeNull();

    await sync.prepare("conv-1", "p1", "m1");
    expect(await onDisk()).toContain("bbbb");
    expect(sync.lookup("conv-1", path)).toMatchObject({ contentHash: "hash-b" });
    expect(sync.fileOf("conv-1", "doc-a")).toBe(path);
  });
});
