/**
 * Failed steps and unreadable Documents in a Note's conversation (#3940): a Document in scope
 * whose read fails records its name on the failed step without inflating the live read count, and
 * a failed own-AI step is marked `failed: true` so the conversation keeps it visible after reply.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import type { NoteTurnEvent } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { conversationFilesOn, filesFolderOf } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

describe("failed steps and unreadable Documents in Note conversations (#3940)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a failed read_passages call on an unreadable Document in scope records the Document's name with done:false without inflating live read counts, and a failed own step records failed:true; fails_when=the unreadable Document's name is empty, read count increases on failure, or own failure loses its failed flag
  it("records the unreadable Document name and failed own step on the turn trail (conversation files switch off)", async () => {
    let readableId = "";
    let unreadableId = "";
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        await agent.callTool({ name: "read_passages", arguments: { documentId: readableId } });
        const failed = (await agent.callTool({
          name: "read_passages",
          arguments: { documentId: unreadableId },
        })) as { isError?: boolean };
        expect(failed.isError).toBe(true);
        request.progress?.({
          kind: "own",
          id: "own-cmd-1",
          state: "going",
          action: { kind: "command", value: "python3 analyze.py" },
        });
        request.progress?.({
          kind: "own",
          id: "own-cmd-1",
          state: "failed",
          action: { kind: "command", value: "python3 analyze.py" },
        });
        return { kind: "finished", reply: "Read what I could." };
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [readable, unreadable] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour report.md", "# Report\n\nPassengers rose 12%.\n"),
      // A corrupt PDF in the same Folder stays in scope as an unreadable Document (0 passages).
      await writeSourceFile(sources, "Corrupt scan.pdf", "not a valid pdf"),
    ]);
    if (!readable || !unreadable) throw new Error("Documents were not added.");
    readableId = readable.id;
    unreadableId = unreadable.id;

    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(readable.id, folder.id);
    await core.assignDocumentGroup(unreadable.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Check both harbour files.")]);
    await client.settled();

    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    await core.askInNote({ mindId: mind.id, words: "Read both files and run the script" });
    await expect
      .poll(() => events.find((event) => event.state === "landed"), { timeout: 10_000 })
      .toBeDefined();

    const landed = events.find((event) => event.state === "landed");
    expect(landed).toBeDefined();
    expect(landed?.steps).toContainEqual(
      expect.objectContaining({
        kind: "call",
        tool: "read_passages",
        summary: "Harbour report",
        documentId: readable.id,
      }),
    );
    expect(landed?.steps).toContainEqual(
      expect.objectContaining({
        kind: "call",
        tool: "read_passages",
        summary: "Corrupt scan",
        done: false,
      }),
    );
    expect(landed?.steps).toContainEqual(
      expect.objectContaining({
        kind: "own",
        action: { kind: "command", value: "python3 analyze.py" },
        failed: true,
      }),
    );
    // Live doing counts never rose past 1 for the failed read.
    const readDoings = events
      .map((event) => event.doing)
      .filter((doing) => doing?.kind === "call" && doing.tool === "read_passages");
    for (const doing of readDoings) {
      if (doing?.kind === "call") expect(doing.count).toBeLessThanOrEqual(1);
    }
  });

  it("lists unreadable Documents in Not ready yet and records failed own steps on the conversation files path", async () => {
    let seenIndex = "";
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const folder = filesFolderOf(request);
        if (!folder) throw new Error("Expected conversation files folder");
        seenIndex = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const rel = seenIndex.match(/^- (library\/[^\s|]+Harbour report[^\s|]*)/m)?.[1] ?? "";
        expect(rel).toBeTruthy();
        request.progress?.({
          kind: "own",
          id: "read-1",
          state: "going",
          action: { kind: "read", value: rel, inFolder: true },
        });
        request.progress?.({
          kind: "own",
          id: "read-1",
          state: "done",
          action: { kind: "read", value: rel, inFolder: true },
        });
        request.progress?.({
          kind: "own",
          id: "own-cmd-1",
          state: "going",
          action: { kind: "command", value: "python3 analyze.py" },
        });
        request.progress?.({
          kind: "own",
          id: "own-cmd-1",
          state: "failed",
          action: { kind: "command", value: "python3 analyze.py" },
        });
        return { kind: "finished", reply: "Read what I could." };
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      await conversationFilesOn(ownAi),
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [readable, unreadable] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour report.md", "# Report\n\nPassengers rose 12%.\n"),
      await writeSourceFile(sources, "Corrupt scan.pdf", "not a valid pdf"),
    ]);
    if (!readable || !unreadable) throw new Error("Documents were not added.");

    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(readable.id, folder.id);
    await core.assignDocumentGroup(unreadable.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Check both harbour files.")]);
    await client.settled();

    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    await core.askInNote({ mindId: mind.id, words: "Read both files and run the script" });
    await expect
      .poll(() => events.find((event) => event.state === "landed"), { timeout: 10_000 })
      .toBeDefined();

    const landed = events.find((event) => event.state === "landed");
    expect(seenIndex).toContain("Not ready yet (1):");
    expect(seenIndex).toContain("Corrupt scan");
    expect(landed?.steps).toContainEqual(
      expect.objectContaining({
        kind: "call",
        tool: "read_passages",
        summary: "Harbour report",
        documentId: readable.id,
      }),
    );
    expect(landed?.steps).toContainEqual(
      expect.objectContaining({
        kind: "own",
        action: { kind: "command", value: "python3 analyze.py" },
        failed: true,
      }),
    );
  });
});
