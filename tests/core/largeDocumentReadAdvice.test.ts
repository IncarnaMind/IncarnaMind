import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { build300PagePdf } from "../../e2e/stress/libraryFixtures";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { runner } from "../helpers/ownRunShared";

const out = process.env.LARGE_DOCUMENT_CAPTURE;
const save = (name: string, text: string | Uint8Array) => {
  if (out) writeFileSync(join(out, name), text);
};

test("large Documents are read in parts that fit and unanswered parts are disclosed", async () => {
  const instructions: string[] = [];
  const descriptions: string[] = [];
  const finalStates: string[] = [];
  for (const format of ["text", "pdf"] as const) {
    let current = "";
    let ended = 0;
    const run = runner(async (agent, request) => {
      instructions.push(request.instructions);
      save(`${current}-conversation-prompt.txt`, request.prompt);
      save(`${current}-conversation-instructions.txt`, request.instructions);
      const tools = await agent.listTools();
      expect(tools.tools.some((tool) => tool.name === "read_passages")).toBe(false);
      save(`${current}-conversation-tools.json`, JSON.stringify(tools, null, 2));
      const folder = filesFolderOf(request);
      expect(folder).not.toBeNull();
      if (folder) {
        const index = readFileSync(join(folder, "library/INDEX.txt"), "utf8");
        expect(index).toContain(format === "text" ? "1.9 MB" : "KB");
        save(`${current}-conversation-index.txt`, index);
      }
      return { kind: "finished", reply: "Done." };
    });
    const adapters = await ownAiWithFiles(run.adapter);
    const { core } = await startAgentsCore(checkingModel({}, []), adapters, { modelSetUp: false });
    const source = await createSourceFolder();
    const long = Array.from(
      { length: 2_000 },
      (_, i) =>
        `Section ${i + 1}. ${"The harbour report records reliable observations and clear findings. ".repeat(14)}\n\n`,
    )
      .join("")
      .slice(0, 2_000_000)
      .padEnd(2_000_000, " ");
    const path = await writeSourceFile(
      source,
      format === "text" ? "Long report.txt" : "Annual survey.pdf",
      format === "text" ? long : build300PagePdf(),
    );
    const small = [];
    for (let n = 0; n < 5; n++)
      small.push(
        await writeSourceFile(
          source,
          `Small ${n + 1}.txt`,
          `Report ${n + 1}. The berth opened at noon.`,
        ),
      );
    const docs = await addAndProcess(core, [path, ...small], 180_000);
    const large = docs[0];
    if (!large) throw Error("Large Document missing");
    const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
    await core.assignDocumentGroup(large.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    descriptions.push(
      (await agent.listTools()).tools.find((tool) => tool.name === "read_passages")?.description ??
        "",
    );
    const mind = await core.createMind({ title: "Report", folderId: folder.id });
    core.on("agents.noteTurn", (turn) => {
      if (turn.state !== "working") ended++;
    });
    try {
      for (const scope of ["alone", "mixed"] as const) {
        current = `${format}-${scope}`;
        if (scope === "mixed")
          for (const d of docs)
            if (d.id !== large.id) await core.assignDocumentGroup(d.id, folder.id);
        const listed = await agent.callTool({ name: "list_minds", arguments: {} });
        save(`${current}-listing.txt`, resultText(listed));
        const listing = listed.structuredContent as {
          folders: { id: string; parts?: number; plan?: string }[];
        };
        const plan = listing.folders.find((each) => each.id === folder.id);
        expect(plan?.parts).toBeGreaterThan(1);
        for (let part = 1; part <= (plan?.parts ?? 0); part++) {
          const result = await agent.callTool({
            name: "read_passages",
            arguments: { folderId: folder.id, part, plan: plan?.plan },
          });
          save(`${current}-part-${part}.txt`, resultText(result));
          expect(result.isError, resultText(result)).not.toBe(true);
          if (part === plan?.parts) finalStates.push(resultText(result));
        }
        const before = ended;
        expect(
          await core.askInNote({ mindId: mind.id, words: "What happened at the harbour?" }),
        ).toMatchObject({ kind: "started" });
        await expect.poll(() => ended, { timeout: 60000 }).toBeGreaterThan(before);
      }
    } finally {
      await agent.close();
      core.close();
    }
  }
  expect(instructions).toHaveLength(4);
  expect(finalStates).toHaveLength(4);
  for (const instruction of instructions) expect(instruction).toContain("find a fact by keyword");
  for (const description of descriptions) expect(description).toContain("a few at a time");
  for (const state of finalStates) expect(state).toContain("which parts you didn’t read");
}, 600_000);
