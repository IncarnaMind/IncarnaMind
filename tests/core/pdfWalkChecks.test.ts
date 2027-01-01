import { beforeAll, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { checkingCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { paragraph, wordFile } from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

test("a changed PDF makes a Note's and a Word report's results need a new check", {
  timeout: 120_000,
}, async () => {
  let verdict = "supported";
  const { core, press, asked } = await checkingCore(() => verdict);
  const folder = await createSourceFolder();
  const seed = Number((process.env.PDF_WALK ?? "1:16").split(":")[0]);
  try {
    const coast = await core.createLibraryGroup({
      name: "Harbour",
      description: "Harbour records.",
    });
    const figure = 412 + seed;
    const sentence = `The ferry carried ${figure} passengers.`;
    const pdf = (text: string) => buildPdf([{ lines: [text] }]);
    const sourcePath = await writeSourceFile(folder, "Source.pdf", pdf(sentence));
    const [source] = await addAndProcess(core, [sourcePath]);
    if (!source) throw new Error("The PDF was not added.");
    await core.assignDocumentGroup(source.id, coast.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Ferry note", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(sentence)]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(asked.documents[sentence]).toContain(source.name);
    const [word] = await addAndProcess(core, [
      await writeSourceFile(folder, "Report.docx", wordFile({ body: paragraph(sentence) })),
    ]);
    if (!word) throw new Error("The Word report was not added.");
    await core.assignDocumentGroup(word.id, coast.id);
    await core.setNotCited(word.id, true);
    await press({ kind: "file", documentId: word.id });
    const file = await connectToFileCheck(core, word.id);
    expect(resultsIn(client).map((each) => each.check.state)).toContain("supported");
    expect(resultsIn(file).map((each) => each.check.state)).toContain("supported");
    expect((await countsOf(core, client, mind.id, coast.id)).health.recheck).toEqual([]);
    expect((await countsOf(core, file, file.targetId, coast.id)).health.recheck).toEqual([]);

    await writeSourceFile(folder, "Source.pdf", pdf(`The ferry carried ${figure + 1} passengers.`));
    await core.reconcileDocuments();
    await waitForProcessing(core, [source.id]);
    expect(
      (await countsOf(core, client, mind.id, coast.id)).health.recheck,
      `seed ${seed}: Note still shows an old figure as supported`,
    ).toHaveLength(1);
    expect(
      (await countsOf(core, file, file.targetId, coast.id)).health.recheck,
      `seed ${seed}: Word report still shows an old figure as supported`,
    ).toHaveLength(1);
    verdict = "contradicted";
    await press({ kind: "note", mindId: mind.id });
    await press({ kind: "file", documentId: word.id });
    expect(resultsIn(client).map((each) => each.check.state)).toContain("contradicted");
    expect(resultsIn(file).map((each) => each.check.state)).toContain("contradicted");
  } finally {
    await core.close();
  }
});
