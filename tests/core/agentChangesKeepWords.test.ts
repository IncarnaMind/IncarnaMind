import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OpenNoteEditor } from "../../src/core/adapters";
import { type AgentNoteChange, GENERATED_MARK } from "../../src/core/api";
import { pendingProposals } from "../../src/shared/proposals";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

const linesOf = (client: MindClient) => {
  const lines: string[] = [];
  readMind(client).forEach((block) => {
    if (block.textContent !== "") lines.push(block.textContent);
  });
  return lines;
};

function typeAtEndOf(client: MindClient, needle: string, typed: string): void {
  for (const block of client.blocks.toArray()) {
    const content = block instanceof Y.XmlElement ? block.get(0) : null;
    if (!(content instanceof Y.XmlText)) continue;
    const plain = (content.toDelta() as { insert: unknown }[])
      .map((run) => (typeof run.insert === "string" ? run.insert : ""))
      .join("");
    if (!plain.includes(needle)) continue;
    content.insert(content.length, typed, { [GENERATED_MARK]: null });
    return;
  }
  throw new Error(`No paragraph holds "${needle}".`);
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("a Note changed by an outside agent", () => {
  // protects=an agent change made while the Note is closed can be undone without losing later typing; fails_when=Undo deletes the paragraph holding the User’s words.
  it("Undo and Redo keep words typed into an agent-added paragraph", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Source.md", "# Source\n\nFacts about tides.\n"),
    ]);
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    if (!doc) throw new Error("No Document was made.");
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);

    const told: AgentNoteChange[] = [];
    core.on("agents.noteChanged", (change) => told.push(change));
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Tide report", markdown: "Opening paragraph." },
      }),
    );
    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version,
          changes: [{ paragraph: "¶1+", text: "AI added draft sentence." }],
        },
      }),
    );
    const step = told.findLast((each) => each.step !== null)?.step;
    if (!step) throw new Error("No Undo step was made.");

    const client = await connectToMind(core, mindId);
    typeAtEndOf(client, "AI added draft sentence.", " USER_IMPORTANT_ADDITION");
    await client.settled();
    expect(linesOf(client)).toContain("AI added draft sentence. USER_IMPORTANT_ADDITION");

    expect(await core.undoAgentChange(step)).toBe("done");
    await expect.poll(() => linesOf(client).join("\n")).not.toContain("AI added draft sentence.");

    expect(linesOf(client).join("\n")).toContain("USER_IMPORTANT_ADDITION");

    expect(await core.redoAgentChange(step)).toBe("done");
    await expect.poll(() => linesOf(client).join("\n")).toContain("AI added draft sentence.");
    expect(linesOf(client).join("\n")).toContain("USER_IMPORTANT_ADDITION");
  });

  // protects=deleting a Note while an editor accepts an agent change preserves its stored words and removes the staging Proposal; fails_when=a late write creates an empty Note or staging returns on Restore.
  it("deleting a Note while its editor accepts a change keeps its original words on Restore", async () => {
    let acceptStarted: () => void = () => {};
    const started = new Promise<void>((r) => {
      acceptStarted = r;
    });
    let finishAccept: (outcome: "not-open") => void = () => {};
    const openNoteEditor: OpenNoteEditor = {
      prepareWrite: async () => ({ open: true, busy: false, token: "tok-1" }),
      acceptInEditor: async () => {
        acceptStarted();
        return new Promise((resolve) => {
          finishAccept = resolve;
        });
      },
    };
    const { core } = await startAgentsCore(replyingModel(), {
      agents: { openNoteEditor },
    });
    const folder = await core.createLibraryGroup({ name: "Work", description: "" });
    const mind = await core.createMind({ title: "Draft", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("User's original text.")]);
    await client.settled();

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );

    const callPromise = agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version,
        changes: [{ paragraph: "¶1+", text: "Staged AI paragraph." }],
      },
    });
    await started;

    await core.deleteMind(mind.id);
    finishAccept("not-open");
    await callPromise;

    await core.restore([{ kind: "mind", id: mind.id }]);
    const reopened = await connectToMind(core, mind.id);
    expect(linesOf(reopened)).toContain("User's original text.");
    expect(linesOf(reopened)).not.toContain("Staged AI paragraph.");

    const leftPending = pendingProposals(reopened.blocks);
    expect(leftPending).toEqual([]);
    await core.closeMind(mind.id);
    const reopenedAgain = await connectToMind(core, mind.id);
    expect(linesOf(reopenedAgain)).toContain("User's original text.");
    expect(linesOf(reopenedAgain)).not.toContain("Staged AI paragraph.");
    expect(pendingProposals(reopenedAgain.blocks)).toEqual([]);
  });
});
