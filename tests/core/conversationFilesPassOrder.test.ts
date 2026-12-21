/**
 * Text taken away leaves the conversation in use first (#4392): one with a request running is
 * passed over at once, never behind a pass over the rest; the rest go one at a time, the most
 * recently used first.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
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

  it("clears a running conversation first when the program loses its consent", async () => {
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
        const start = await core.askInNote({ mindId: mind.id, pairingId, words: "Sum up." });
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        return start;
      };

      const gate = world.gateNext();
      const running = await ask("Running");
      await gate.entered;
      const ids: string[] = [];
      for (const title of ["Older", "Newer"]) {
        const start = await ask(title);
        await turnEnd(world, start);
        ids.push(start.conversationId);
      }
      const [older, newer] = ids;

      await core.revokeConsent("hosted-agents", `agent:${pairingId}`);
      await expect.poll(() => world.cleared.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
      expect(world.cleared.slice(0, 3)).toEqual([running.conversationId, newer, older]);
      gate.release();
      await turnEnd(world, running);
    } finally {
      await world.close();
    }
  });

  it("takes both of two changes from a running conversation within 2 s while a slow pass over 19 others runs", async () => {
    await buildAgentShim();
    const world = await startWorld();
    try {
      const { core } = world;
      const alpha = await core.createLibraryGroup({ name: "Alpha", description: "" });
      const beta = await core.createLibraryGroup({ name: "Beta", description: "" });
      // The Notes' own Folder holds no Document, so each Note searches every shared Document.
      const notes = await core.createLibraryGroup({ name: "Notes", description: "" });
      const src = await createSourceFolder();
      const [harbour, pier] = await addAndProcess(core, [
        await writeSourceFile(src, "Harbour.md", "# Harbour\n\nThe fact qd0v1q holds.\n"),
        await writeSourceFile(src, "Pier.md", "# Pier\n\nThe fact qd1v1q holds.\n"),
      ]);
      if (!harbour || !pier) throw new Error("Could not add the Documents");
      await core.assignDocumentGroup(harbour.id, alpha.id);
      await core.assignDocumentGroup(pier.id, beta.id);
      const pairingId = await connectProgram(world, "claude-code", [alpha.id, beta.id, notes.id]);
      const ask = async (title: string) => {
        const mind = await core.createMind({ title, folderId: notes.id });
        const start = await core.askInNote({ mindId: mind.id, pairingId, words: "Sum up." });
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        return start;
      };
      const ended: string[] = [];
      for (let at = 0; at < 19; at += 1) {
        const start = await ask(`Idle ${at}`);
        await turnEnd(world, start);
        ended.push(start.conversationId);
      }
      const gate = world.gateNext();
      const running = await ask("Running");
      await gate.entered;
      const library = (id: string) => join(world.conversationsDir, id, "library");
      const holds = (id: string) =>
        [join("Alpha", "Harbour.txt"), join("Beta", "Pier.txt")].filter((rel) =>
          existsSync(join(library(id), rel)),
        );
      expect(holds(running.conversationId)).toHaveLength(2);

      // 19 removals of 150 ms each keep a pass over the idle conversations busy for about 3 s.
      world.faults.removeDelayMs = 150;
      await core.updateAgent(pairingId, { folderIds: [alpha.id, notes.id] });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await core.deleteDocument(harbour.id);
      await expect
        .poll(() => holds(running.conversationId), { timeout: 2_000, interval: 50 })
        .toEqual([]);

      await expect.poll(() => ended.flatMap(holds), { timeout: 20_000, interval: 200 }).toEqual([]);
      gate.release();
      await turnEnd(world, running);
    } finally {
      await world.close();
    }
  });

  // protects=walling a Folder while idle conversations are mid-drain still removes copies of its Documents from every idle conversation (#4818); fails_when=pendingRest drops or skips idle conversations after a mid-drain wall change
  it("removes copies of a Folder walled while idle conversations are still draining", async () => {
    await buildAgentShim();
    const world = await startWorld();
    try {
      const { core } = world;
      const alpha = await core.createLibraryGroup({ name: "Alpha", description: "" });
      const beta = await core.createLibraryGroup({ name: "Beta", description: "" });
      const notes = await core.createLibraryGroup({ name: "Notes", description: "" });
      const src = await createSourceFolder();
      const [harbour, pier] = await addAndProcess(core, [
        await writeSourceFile(src, "Harbour.md", "# Harbour\n\nThe fact qd0v1q holds.\n"),
        await writeSourceFile(src, "Pier.md", "# Pier\n\nThe fact qd1v1q holds.\n"),
      ]);
      if (!harbour || !pier) throw new Error("Could not add the Documents");
      await core.assignDocumentGroup(harbour.id, alpha.id);
      await core.assignDocumentGroup(pier.id, beta.id);
      const pairingId = await connectProgram(world, "claude-code", [alpha.id, beta.id, notes.id]);
      const ended: string[] = [];
      for (let at = 0; at < 6; at += 1) {
        const mind = await core.createMind({ title: `Idle ${at}`, folderId: notes.id });
        const start = await core.askInNote({ mindId: mind.id, pairingId, words: "Sum up." });
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        await turnEnd(world, start);
        ended.push(start.conversationId);
      }

      const library = (id: string) => join(world.conversationsDir, id, "library");
      const holds = (id: string) =>
        [join("Alpha", "Harbour.txt"), join("Beta", "Pier.txt")].filter((rel) =>
          existsSync(join(library(id), rel)),
        );
      for (const id of ended) {
        expect(holds(id)).toEqual([join("Alpha", "Harbour.txt"), join("Beta", "Pier.txt")]);
      }

      // Start a long idle drain by deleting Harbour.md, wait until the drain has processed at least
      // one idle conversation, then wall Beta while the rest are still draining.
      world.faults.removeDelayMs = 150;
      await core.deleteDocument(harbour.id);
      await expect
        .poll(() => world.removed.length, { timeout: 10_000, interval: 25 })
        .toBeGreaterThanOrEqual(1);
      expect(world.removed.length).toBeLessThan(ended.length);

      await core.updateLibraryGroup(beta.id, { name: "Beta", description: "", keepInside: true });
      await expect.poll(() => ended.flatMap(holds), { timeout: 20_000, interval: 100 }).toEqual([]);
    } finally {
      await world.close();
    }
  });
});
