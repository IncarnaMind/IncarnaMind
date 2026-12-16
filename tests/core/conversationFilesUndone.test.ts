/**
 * A change that takes a Document away, undone before the pass it asked for runs (#4392): the pass
 * keeps what the program may read when it runs, so the copy stays byte for byte and the index still
 * lists it, whether the change is undone within the settle time or while a layout is running.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import { REACH_SETTLE_MS } from "../../src/core/agents/conversationFilesReachWatch";
import { buildAgentShim } from "../helpers/agents";
import { startWorld, turnEnd } from "../helpers/conversationFilesWorld";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

interface Shared {
  readonly core: Core;
  readonly pairingId: string;
  readonly alpha: string;
  readonly beta: string;
  readonly harbour: string;
}

/** Each way of taking Harbour away, and the step that undoes it. */
const CHANGES: readonly {
  readonly name: string;
  take(at: Shared): Promise<unknown>;
  undo(at: Shared): Promise<unknown>;
}[] = [
  {
    name: "a deletion restored",
    take: ({ core, harbour }) => core.deleteDocument(harbour),
    undo: ({ core, harbour }) => core.restore([{ kind: "document", id: harbour }]),
  },
  {
    name: "a Folder unshared and shared again",
    take: ({ core, pairingId, alpha }) => core.updateAgent(pairingId, { folderIds: [alpha] }),
    undo: ({ core, pairingId, alpha, beta }) =>
      core.updateAgent(pairingId, { folderIds: [alpha, beta] }),
  },
  {
    name: "a Document moved out and back",
    take: async ({ core, harbour }) => {
      const gamma = await core.createLibraryGroup({ name: "Gamma", description: "" });
      await core.assignDocumentGroup(harbour, gamma.id);
    },
    undo: ({ core, harbour, beta }) => core.assignDocumentGroup(harbour, beta),
  },
  {
    name: "a wall put up and taken down",
    take: ({ core, beta }) =>
      core.updateLibraryGroup(beta, { name: "Beta", description: "", keepInside: true }),
    undo: ({ core, beta }) =>
      core.updateLibraryGroup(beta, { name: "Beta", description: "", keepInside: false }),
  },
];

/** A Note in Alpha whose conversation holds Harbour, from Beta, with both Folders shared. */
async function setUp() {
  await buildAgentShim();
  const world = await startWorld();
  const { core } = world;
  const alpha = await core.createLibraryGroup({ name: "Alpha", description: "" });
  const beta = await core.createLibraryGroup({ name: "Beta", description: "" });
  const src = await createSourceFolder();
  const [harbour] = await addAndProcess(core, [
    await writeSourceFile(src, "Harbour.md", "# Harbour\n\nThe fact qd0v1q holds.\n"),
  ]);
  if (!harbour) throw new Error("Could not add the Document");
  await core.assignDocumentGroup(harbour.id, beta.id);
  const { pairing } = await core.connectAgent({
    name: "Program claude-code",
    client: "claude-code",
    folderIds: [alpha.id, beta.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Brief", folderId: alpha.id });
  const start = await core.askInNote({ mindId: mind.id, pairingId: pairing.id, words: "Sum up." });
  if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
  await turnEnd(world, start);
  const library = join(world.conversationsDir, start.conversationId, "library");
  const copy = join(library, "Beta", "Harbour.txt");
  const shared: Shared = {
    core,
    pairingId: pairing.id,
    alpha: alpha.id,
    beta: beta.id,
    harbour: harbour.id,
  };
  return { world, shared, mindId: mind.id, conversationId: start.conversationId, library, copy };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, REACH_SETTLE_MS + 900));

describe("a change that takes a Document away, undone at once (#4392)", () => {
  it.each(CHANGES)("keeps the copy after $name within the settle time", async (change) => {
    const { world, shared, library, copy } = await setUp();
    try {
      const before = await readFile(copy);
      await change.take(shared);
      await change.undo(shared);
      await settled();
      expect(await readFile(copy)).toEqual(before);
      expect(await readFile(join(library, "INDEX.txt"), "utf8")).toContain("Harbour");
    } finally {
      await world.close();
    }
  });

  it.each(CHANGES)("keeps the copy after $name while a layout is running", async (change) => {
    const { world, shared, mindId, conversationId, library, copy } = await setUp();
    try {
      const before = await readFile(copy);
      world.faults.holdNextSync = true;
      const asking = world.core.askInNote({
        mindId,
        pairingId: shared.pairingId,
        words: "Again.",
        conversationId,
      });
      await expect.poll(() => world.syncHeld()).toBe(true);
      await change.take(shared);
      await change.undo(shared);
      // The pass is queued behind the held layout before the layout writes.
      await settled();
      world.releaseSync();
      const start = await asking;
      if (start.kind !== "started" && start.kind !== "sent") throw new Error(start.kind);
      await turnEnd(world, start);
      await settled();
      expect(await readFile(copy)).toEqual(before);
      expect(await readFile(join(library, "INDEX.txt"), "utf8")).toContain("Harbour");
    } finally {
      await world.close();
    }
  });
});
