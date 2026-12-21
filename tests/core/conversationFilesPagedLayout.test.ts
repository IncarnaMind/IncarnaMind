/**
 * The layout made while the User types reads a large Document's copy a part at a time (#4392).
 * Taken away between two of its parts (deleted, moved out of reach or unshared), the copy never
 * reaches the disk; the app closing between two parts publishes nothing.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { setMindScope } from "../../src/shared/mindScope";
import { ended, startConversationFilesCore } from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary, changeDocumentText } from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";

/** Three parts and more: the large Document is Report-0, in the Folder taken away. */
const LARGE = 3 * 1024 * 1024;
const SMALL = 2_000;

type Change = "deleted" | "moved out of reach" | "unshared";

async function setUp() {
  const env = await startConversationFilesCore();
  const library = await buildSyntheticLibrary(
    env.core,
    env.dataDir,
    await createTempDataFolder(),
    6,
    2,
    [LARGE, SMALL, SMALL, SMALL, SMALL, SMALL],
  );
  const [taken, kept] = library.folderIds;
  if (!taken || !kept) throw new Error("Expected two Folders");
  const away = await env.core.createLibraryGroup({ name: "Away", description: "Not shared." });
  await env.core.updateAgent(env.pairing.id, { folderIds: [taken, kept] });
  const asking = await env.core.createMind({ title: "Asking", folderId: kept });
  const client = await connectToMind(env.core, asking.id);
  setMindScope(client.doc, { folderIds: [taken, kept], documentIds: [], tagIds: [] });
  await client.settled();
  client.doc.destroy();
  const large = library.documentIds[0] ?? "";
  const small = library.documentIds[2] ?? "";
  return { env, taken, kept, away: away.id, asking, large, small };
}

/** Every file name under the conversations' folder, wherever it is. */
async function namesUnder(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries.filter((each) => each.isFile()).map((each) => each.name);
  } catch {
    return [];
  }
}

/** Looks for the copy every few milliseconds until stopped: whether it was ever on disk. */
function watchFor(dir: string, name: string) {
  let seen = false;
  let watching = true;
  const looking = (async () => {
    while (watching) {
      if ((await namesUnder(dir)).includes(name)) seen = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  })();
  return {
    stop: async () => {
      watching = false;
      await looking;
      return seen;
    },
  };
}

describe("a large Document's copy read in parts while the User types (#4392)", {
  timeout: 120_000,
}, () => {
  it.each(["deleted", "moved out of reach", "unshared"] as const)(
    "%s between two of its parts: never on disk, and the rest laid out",
    async (change: Change) => {
      const world = await setUp();
      const { env } = world;
      let changed: Promise<unknown> | null = null;
      let parts = 0;
      env.hooks.onPart = (relPath) => {
        if (!relPath.endsWith("Report-0.txt") || changed) return;
        parts += 1;
        if (parts < 2) return;
        changed =
          change === "deleted"
            ? env.core.deleteDocument(world.large)
            : change === "unshared"
              ? env.core.updateAgent(env.pairing.id, { folderIds: [world.kept] })
              : env.core.moveToFolder({ documentIds: [world.large], folderId: world.away });
      };
      const watch = watchFor(env.conversationsDir, "Report-0.txt");

      const typing = env.core.typedInNote({ mindId: world.asking.id, conversationId: null });
      await vi.waitFor(() => expect(changed, "taken away between two parts").not.toBeNull(), {
        timeout: 30_000,
      });
      await changed;
      await typing;
      const start = await env.core.askInNote({ mindId: world.asking.id, words: "Every report." });
      if (start.kind !== "started") throw new Error(`Expected a start, got ${start.kind}`);
      expect((await ended(env.core, start, env.events)).state).toBe("landed");

      expect(await watch.stop()).toBe(false);
      const names = await namesUnder(env.conversationsDir);
      expect(names).not.toContain("Report-0.txt");
      // In the Folder still shared; the test Library names odd-numbered Documents in Chinese.
      expect(names).toContain("报告-1.txt");
    },
  );

  it("publishes nothing when the app closes between two of its parts", async () => {
    const world = await setUp();
    const { env } = world;
    let closed = false;
    let parts = 0;
    env.hooks.onPart = (relPath) => {
      if (!relPath.endsWith("Report-0.txt") || closed) return;
      parts += 1;
      if (parts < 2) return;
      closed = true;
      env.core.close();
    };
    const watch = watchFor(env.conversationsDir, "Report-0.txt");
    await env.core.typedInNote({ mindId: world.asking.id, conversationId: null }).catch(() => {});
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 30_000 });
    // Long enough for a write that went on to reach the disk.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await watch.stop()).toBe(false);
    expect(await namesUnder(env.conversationsDir)).not.toContain("INDEX.txt");
  });

  // protects=a large Document that gets a new version between two parts of its copy's read is laid out again for that version: the copy holds its text and its path names that version, so a quote of it is judged against the version it was read from (#4392); fails_when=the copy holds the new text under the path of the version planned before
  it("lays the copy out again when another version is kept between two of its parts", async () => {
    const world = await setUp();
    const { env } = world;
    const NEW_TEXT = "The second version of the report.";
    let changed = false;
    let parts = 0;
    let bound: Readonly<Record<string, { documentId: string; contentHash: string }>> = {};
    env.hooks.afterSync = (_key, bindings) => {
      bound = bindings;
    };
    env.hooks.onPart = (relPath) => {
      if (!relPath.endsWith("Report-0.txt") || changed) return;
      parts += 1;
      if (parts < 2) return;
      changed = true;
      changeDocumentText(env.dataDir, world.large, NEW_TEXT);
    };
    await env.core.typedInNote({ mindId: world.asking.id, conversationId: null });
    expect(changed, "a new version between two parts").toBe(true);

    const [relPath, binding] =
      Object.entries(bound).find(([path]) => path.endsWith("Report-0.txt")) ?? [];
    if (!relPath || !binding) throw new Error("No copy of the large Document was laid out");
    const now = (await env.core.listDocuments()).find((each) => each.id === world.large);
    expect(binding.contentHash).toBe(now?.contentHash);
    const copies = await readdir(env.conversationsDir, { recursive: true, withFileTypes: true });
    const copy = copies.find((each) => each.isFile() && each.name === "Report-0.txt");
    if (!copy) throw new Error("The copy is not on disk");
    expect(await readFile(join(copy.parentPath, copy.name), "utf8")).toContain(NEW_TEXT);
  });

  // protects=a Document that fits one part is read with the version it is laid out for: a new version kept just after the version is looked at never reaches a copy whose path names the version before (#4392); fails_when=the copy holds the new text under the path of the version planned before
  it("lays a small Document's copy out with the version it read", async () => {
    const world = await setUp();
    const { env } = world;
    const NEW_TEXT = "The second version of a short report.";
    let changed = false;
    let bound: Readonly<Record<string, { documentId: string; contentHash: string }>> = {};
    env.hooks.afterSync = (_key, bindings) => {
      bound = bindings;
    };
    env.hooks.onRead = (relPath) => {
      if (!relPath.endsWith("Report-2.txt") || changed) return;
      changed = true;
      changeDocumentText(env.dataDir, world.small, NEW_TEXT);
    };
    await env.core.typedInNote({ mindId: world.asking.id, conversationId: null });
    expect(changed, "a new version as the copy was read").toBe(true);

    const [relPath, binding] =
      Object.entries(bound).find(([path]) => path.endsWith("Report-2.txt")) ?? [];
    if (!relPath || !binding) throw new Error("No copy of the small Document was laid out");
    const copies = await readdir(env.conversationsDir, { recursive: true, withFileTypes: true });
    const copy = copies.find((each) => each.isFile() && each.name === "Report-2.txt");
    if (!copy) throw new Error("The copy is not on disk");
    const text = await readFile(join(copy.parentPath, copy.name), "utf8");
    const now = (await env.core.listDocuments()).find((each) => each.id === world.small);
    expect(text.includes(NEW_TEXT)).toBe(binding.contentHash === now?.contentHash);
  });
});
