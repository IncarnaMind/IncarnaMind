/**
 * Text taken away leaves the conversation in use first (#4392): one with a request running, then
 * the most recently used, one conversation at a time, so its copies go before the rest's.
 */
import { describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { connectProgram, startWorld, turnEnd } from "../helpers/conversationFilesWorld";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

describe("the order copies taken away leave in (#4392)", () => {
  it("takes them from a running conversation first, then the most recently used", async () => {
    await buildAgentShim();
    const world = await startWorld();
    try {
      const { core } = world;
      const alpha = await core.createLibraryGroup({ name: "Alpha", description: "" });
      const src = await createSourceFolder();
      const [harbour] = await addAndProcess(core, [
        await writeSourceFile(src, "Harbour.md", "# Harbour\n\nThe fact qd0v1q holds.\n"),
      ]);
      if (!harbour) throw new Error("Could not add the Document");
      await core.assignDocumentGroup(harbour.id, alpha.id);
      const pairingId = await connectProgram(world, "claude-code", [alpha.id]);
      const ask = async (title: string) => {
        const mind = await core.createMind({ title, folderId: alpha.id });
        return core.askInNote({ mindId: mind.id, pairingId, words: "Sum up." });
      };

      // Asked first and still running, so it is the least recently laid out.
      const gate = world.gateNext();
      const running = await ask("Running");
      if (running.kind !== "started") throw new Error(`Not started: ${running.kind}`);
      await gate.entered;
      const ids: string[] = [];
      for (const title of ["Older", "Newer"]) {
        const start = await ask(title);
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        await turnEnd(world, start);
        ids.push(start.conversationId);
      }
      const [older, newer] = ids;

      await core.deleteDocument(harbour.id);
      await expect.poll(() => world.removed.length, { timeout: 10_000 }).toBe(3);
      expect(world.removed).toEqual([running.conversationId, newer, older]);
      gate.release();
      await turnEnd(world, running);
    } finally {
      await world.close();
    }
  });
});
