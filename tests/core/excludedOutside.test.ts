/**
 * Outside-agent file checks attach excluded same-text copies (such as a PDF printed from the checked
 * Word file, #2216) to `unsupported` verdicts so the claim card names the left-out copy just as
 * built-in checks do.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { ALL_SHARED_ID } from "../../src/core";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { agreement } from "../helpers/sameTextAgreements";
import { printedPdf, wordOf } from "../helpers/sameTextFiles";

interface Task {
  mindId: string;
  task: string;
  sentences: { n: number; text: string }[];
}

async function callJson<T>(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await agent.callTool({ name, arguments: args });
  const content = (result.content as { type: string; text?: string }[] | undefined) ?? [];
  const text = content.find((item) => item.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

// protects=an outside-agent file check attaches same-text copies to unsupported marks so the claim card shows "Also in …: not counted" (#2216, #4256); fails_when=outside-agent unsupported results leave excluded empty when a PDF copy of the checked Word file is in the Library
test("an outside-agent check of a Word file names its PDF copy as same-text excluded on unsupported marks", async () => {
  const { core, models } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
  const folder = await createSourceFolder();
  const text = agreement("en");
  const wordPath = join(folder, "Services Agreement.docx");
  const pdfPath = join(folder, "Services Agreement.pdf");
  const otherPath = join(folder, "Side note.md");
  await writeFile(wordPath, wordOf(text, "en"));
  await writeFile(pdfPath, printedPdf([text], "en", "Services Agreement").bytes);
  await writeFile(otherPath, "# Side note\n\nNo clause of the agreement appears here.\n");

  const docs = await addAndProcess(core, [wordPath, pdfPath, otherPath], 60_000);
  const word = docs.find((each) => each.path === wordPath);
  const pdf = docs.find((each) => each.path === pdfPath);
  if (!word || !pdf) throw new Error("Expected Word and PDF documents to be added.");

  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);

  await core.checkItem({ item: { kind: "file", documentId: word.id }, pairingId: "none" });
  const client = await connectToFileCheck(core, word.id);
  await core.askAgent({ pairingId: pairing.id, mindId: client.targetId, ask: { kind: "check" } });
  const task = await callJson<Task>(agent, "check_mind_yourself", {
    mindId: client.targetId,
    from: 0,
    count: 1,
  });
  const first = task.sentences[0];
  if (!first) throw new Error("Expected at least one sentence in the file check task.");

  await callJson(agent, "report_check", {
    mindId: client.targetId,
    task: task.task,
    results: [
      {
        n: first.n,
        verdict: "not found",
        explanation: "No other Document backs this clause.",
      },
    ],
  });

  await client.settled();
  const spans = claimSpans(readMind(client), null);
  const mark = spans.find((each) => each.check.state === "unsupported");
  expect(mark).toBeDefined();
  expect(mark?.check.excluded).toEqual([
    { documentId: pdf.id, documentName: pdf.name, reason: "same-text" },
  ]);
  expect(models.specs).toHaveLength(0);
}, 60_000);
