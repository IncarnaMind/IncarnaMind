import { connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { WorkbookBuilder } from "./financeWorkbooks";
import { structured } from "./handedFiles";

/**
 * A workbook of `rows` rows of six cells whose check the User asked of Claude Code, and the
 * Citation of the source that supports each of its figures; the core and Claude Code's pairing make
 * other Notes beside it.
 */
export async function workbookToCheck(rows: number) {
  const { core } = await startAgentsCore(checkingModel({}, []), undefined, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Source.md",
      "# Audit\n\nEvery metric value in the schedule is 42.\n",
    ),
  ]);
  if (!doc) throw new Error("The source wasn't read.");
  const folder = await core.createLibraryGroup({ name: "Audit", description: "Audit." });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "metric value 42" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: {
        citations: passages.map(({ passageId }) => ({
          passageId,
          quote: "Every metric value in the schedule is 42.",
        })),
      },
    }),
  );
  const cite = citations.find((each) => each.cite !== null)?.cite;
  if (!cite) throw new Error("Nothing to cite.");
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Large");
  sheet.text("A1", "Item").text("B1", "Q1").text("C1", "Q2").text("D1", "Q3").text("E1", "Q4");
  sheet.text("F1", "FY");
  for (let row = 2; row <= rows + 1; row++) {
    sheet.text(`A${row}`, `Metric ${row}`);
    for (const column of ["B", "C", "D", "E", "F"]) sheet.text(`${column}${row}`, "42 units");
  }
  const [large] = await addAndProcess(core, [
    await writeSourceFile(sources, "Large.xlsx", book.xlsx()),
  ]);
  if (!large) throw new Error("The workbook wasn't read.");
  await core.assignDocumentGroup(large.id, folder.id);
  const start = await core.checkItem({ item: { kind: "file", documentId: large.id } });
  if (start.kind === "refused") throw new Error(`Not checked: ${start.made.reason}`);
  const mindId = start.targetId;
  await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
  return { core, pairing, agent, mindId, cite };
}
