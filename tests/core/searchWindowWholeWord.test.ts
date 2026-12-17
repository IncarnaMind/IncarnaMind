/**
 * A search result's window over a sentence longer than it centres on a word searched for (#3963),
 * found as a whole word: the same letters inside another word ("rate" in "separate") are passed over.
 */
import { beforeAll, expect, test } from "vitest";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { structured } from "../helpers/handedFiles";
import { replyingModel } from "../helpers/models";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

test("a search for a word centres its window on the word, not on letters inside another", {
  timeout: 60_000,
}, async () => {
  const filler = Array.from({ length: 180 }, (_, index) => `harbour${index}`).join(" ");
  const sentence = `The ferry timetables are kept separate from ${filler} and the fare rate is twelve percent`;
  expect(sentence.length).toBeGreaterThan(1900);
  const { core } = await startAgentsCore(replyingModel("ok"));
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Fares.txt", Buffer.from(`${sentence}\n`)),
  ]);
  const folder = await core.createLibraryGroup({ name: "Notes", description: "" });
  await core.assignDocumentGroup(doc?.id ?? "", folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectLegacyAgent(launch);
  const found = structured<{ passages: { text: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "rate" } }),
  );
  expect(found.passages[0]?.text).toMatch(/\bfare rate is twelve percent/);
  core.close();
});
