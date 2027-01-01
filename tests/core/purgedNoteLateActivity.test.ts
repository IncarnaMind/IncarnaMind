import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

test("a Check that finishes after permanent deletion keeps its count without the Note name", async () => {
  const claim = "The harbour recorded sixty crossings in March.";
  let release = () => {};
  let reached = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const model = checkingModel({
    [claim]: {
      reply: () => ({
        text: "Verdict: unsupported\nEvidence: []",
        pause: { after: 0, until: held, reached },
      }),
    },
  });
  const { core, dataDir } = await startAgentsCore(model);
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
  try {
    const created = await agent.callTool({
      name: "create_mind",
      arguments: { title: "Jasper late note", markdown: claim },
    });
    const mindId = (created.structuredContent as { mindId: string }).mindId;
    const check = agent.callTool({ name: "check_mind", arguments: { mindId } });
    await started;
    await core.deleteMind(mindId);
    await core.deletePermanently([{ kind: "mind", id: mindId }]);
    expect(
      (await core.listAgentActivity(pairing.id)).some((row) => row.tool === "check_mind"),
    ).toBe(false);
    release();
    await check;
    const db = new DatabaseSync(join(dataDir, DATABASE_FILE), { readOnly: true });
    try {
      const row = db
        .prepare(
          "SELECT tool, summary, effects, outcome, created_at FROM agent_activity WHERE tool = 'check_mind'",
        )
        .get();
      expect(row).toMatchObject({
        tool: "check_mind",
        summary: "",
        outcome: expect.any(String),
        created_at: expect.any(String),
      });
      expect(JSON.stringify(row)).not.toContain("Jasper late note");
    } finally {
      db.close();
    }
  } finally {
    release();
    await agent.close();
    await core.close();
  }
}, 60_000);
