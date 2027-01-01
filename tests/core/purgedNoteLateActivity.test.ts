import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

test("activity written after permanent deletion keeps no Note name", async () => {
  const claim = "The harbour recorded sixty crossings in March.";
  let release = () => {};
  let reached = () => {};
  let releaseRead = () => {};
  let reachedRead = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const heldRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const startedRead = new Promise<void>((resolve) => {
    reachedRead = resolve;
  });
  const model = checkingModel({
    [claim]: {
      reply: () => ({
        text: "Verdict: unsupported\nEvidence: []",
        pause: { after: 0, until: held, reached },
      }),
    },
  });
  const { core, dataDir } = await startAgentsCore(model, {
    agents: {
      beforeCall: async (tool) => {
        if (tool === "read_mind") {
          reachedRead();
          await heldRead;
        }
      },
    },
  });
  const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
  const sources = await createSourceFolder();
  const [document] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "The harbour recorded seventy crossings in April."),
  ]);
  if (!document) throw new Error("Document was not added.");
  await core.assignDocumentGroup(document.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Agent",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const reader = await connectLegacyAgent(launch);
  const emitted: string[] = [];
  core.on("agents.activity", (activity) => {
    if (activity.tool === "read_mind") emitted.push(activity.summary);
  });
  try {
    const created = await agent.callTool({
      name: "create_mind",
      arguments: { title: "Jasper late note", markdown: claim },
    });
    const mindId = (created.structuredContent as { mindId: string }).mindId;
    const check = agent.callTool({ name: "check_mind", arguments: { mindId } });
    await started;
    const read = reader.callTool({ name: "read_mind", arguments: { mindId } });
    await startedRead;
    await core.deleteMind(mindId);
    await core.deletePermanently([{ kind: "mind", id: mindId }]);
    const beforeRead = await core.listAgentActivity(pairing.id);
    expect(beforeRead.some((row) => row.tool === "check_mind")).toBe(true);
    expect(beforeRead.some((row) => row.tool === "read_mind")).toBe(false);
    release();
    releaseRead();
    await Promise.all([check, read]);
    const db = new DatabaseSync(join(dataDir, DATABASE_FILE), { readOnly: true });
    try {
      const row = db
        .prepare(
          "SELECT tool, summary, effects, outcome, created_at FROM agent_activity WHERE tool = 'read_mind'",
        )
        .get();
      expect(row).toMatchObject({
        tool: "read_mind",
        summary: "",
        outcome: expect.any(String),
        created_at: expect.any(String),
      });
      expect(JSON.stringify(row)).not.toContain("Jasper late note");
    } finally {
      db.close();
    }
    expect(emitted).toEqual([""]);
  } finally {
    release();
    releaseRead();
    await reader.close();
    await agent.close();
    await core.close();
  }
}, 60_000);
