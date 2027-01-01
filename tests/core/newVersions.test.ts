/**
 * A corrected draft of a file the User checked, added beside it (#5011): the checked Document can
 * take it as its new version, by the User's press alone, and give it back.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import type { Core, Document } from "../../src/core";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, resultsIn } from "../helpers/checkedFiles";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { paragraph, wordFile } from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

const TEXTS = {
  en: {
    old: "Harbour report",
    corrected: "Harbour report v2",
    facts: "Boats, piers, lamps, crews, tides, fees and the harbour office.",
    same: [
      "The harbour has 14 berths and a slipway on its north side.",
      "Its lamps were changed for new ones in the spring of 2025.",
      "Two crews work the pilot boats by day and one crew works at night.",
      "Visitors pay a fee at the harbour office before they leave the pier.",
      "The tide gauge by the lock is read each morning at six.",
    ],
    wrong: "The new pier cost 4.2 million.",
    right: "The new pier cost 5.2 million.",
  },
  zh: {
    old: "港口报告",
    corrected: "港口报告 修订稿",
    facts: "船只、码头、灯具、班组、潮汐、费用和港务办公室。",
    same: [
      "港口共有十四个泊位，北侧还有一条滑道。",
      "港口的灯具在2025年春天全部更换为新灯。",
      "引航船白天由两个班组值守，夜间由一个班组值守。",
      "来访船只离开码头之前要到港务办公室缴纳费用。",
      "船闸旁的潮位计每天早上六点读数一次。",
    ],
    wrong: "新码头造价420万元。",
    right: "新码头造价520万元。",
  },
} as const;

const LANGUAGES = ["en", "zh"] as const;
type Texts = (typeof TEXTS)[keyof typeof TEXTS];

const word = (lines: readonly string[]) =>
  wordFile({ body: lines.map((line) => paragraph(line)).join("") });

async function checkedReport({ old, facts, same, wrong }: Texts) {
  const made = await checkedFilesCore(facts, (text) =>
    text === wrong ? "contradicted" : "supported",
  );
  const path = await writeSourceFile(made.files, `${old}.docx`, word([...same, wrong]));
  const { document } = await made.checked(path);
  return { ...made, report: document, path };
}

const addFile = async (core: Core, path: string): Promise<Document> => {
  const [added] = await addAndProcess(core, [path]);
  if (!added) throw new Error("Not added.");
  return added;
};

const textOf = async (core: Core, id: string) =>
  (await core.readDocumentText(id)).pages.map(({ text }) => text).join("\n");

const settled = async (core: Core) =>
  waitForProcessing(
    core,
    (await core.listDocuments()).map(({ id }) => id),
  );

const statesOf = async (core: Core, id: string) => {
  const check = await connectToFileCheck(core, id);
  await check.settled();
  return resultsIn(check).map(({ sentence, check: { state } }) => [sentence, state]);
};

test.each(LANGUAGES)(
  "the checked file takes the corrected one's text and name, keeps its Folder and the results of what didn't change, and Undo puts both back (%s)",
  async (language) => {
    const texts = TEXTS[language];
    const { core, files, coast, report, path, asked, press } = await checkedReport(texts);
    const before = await statesOf(core, report.id);
    expect(before.length).toBeGreaterThanOrEqual(texts.same.length);
    const added = await addFile(
      core,
      await writeSourceFile(files, `${texts.corrected}.docx`, word([...texts.same, texts.right])),
    );
    expect((await core.olderVersionOf(added.id))?.id).toBe(report.id);

    const made = await core.makeNewVersion({ documentId: report.id, addedId: added.id });
    expect(made).toMatchObject({
      document: { id: report.id, name: texts.corrected },
      addedId: added.id,
      before: path,
      checked: true,
    });
    await settled(core);
    const now = (await core.listDocuments()).filter((each) => each.kind === "docx");
    expect(now.map(({ id, name }) => [id, name])).toEqual([[report.id, texts.corrected]]);
    expect((await core.getLibrary()).assignments).toContainEqual(
      expect.objectContaining({ documentId: report.id, groupId: coast.id }),
    );
    expect(await textOf(core, report.id)).toContain(texts.right);
    expect((await core.listDeleted()).map(({ id }) => id)).not.toContain(added.id);

    asked.sentences.length = 0;
    await press({ kind: "file", documentId: report.id });
    expect(asked.sentences).toEqual([texts.right]);

    await core.takeBackNewVersion({
      documentId: report.id,
      addedId: made.addedId,
      before: made.before,
    });
    await settled(core);
    const back = (await core.listDocuments()).filter((each) => each.kind === "docx");
    expect(new Set(back.map(({ id, name }) => `${id} ${name}`))).toEqual(
      new Set([`${report.id} ${texts.old}`, `${added.id} ${texts.corrected}`]),
    );
    expect(await textOf(core, report.id)).toContain(texts.wrong);
    expect(await textOf(core, added.id)).toContain(texts.right);
    expect(await statesOf(core, report.id)).toEqual(before);
  },
  120_000,
);

test("no file is offered that is another text, another kind, in a Linked folder, unchecked, or that has a check of its own; of two, the closest is", async () => {
  const { same, wrong, right, facts } = TEXTS.en;
  const { core, files, coast, report, checked, press } = await checkedReport(TEXTS.en);
  const named = (name: string, lines: readonly string[]) =>
    writeSourceFile(files, `${name}.docx`, word(lines));

  const other = await addFile(
    core,
    await named("Menu", [facts, "Soup comes first.", "Then there is fish with peas."]),
  );
  expect(await core.olderVersionOf(other.id)).toBeNull();
  const notes = await addFile(
    core,
    await writeSourceFile(files, "Notes.md", [...same, right].join("\n\n")),
  );
  expect(await core.olderVersionOf(notes.id)).toBeNull();

  const middle = await checked(await named("Middle", [...same.slice(1), right, "A new line."]));
  expect(await core.olderVersionOf(middle.document.id)).toBeNull();
  const last = await addFile(
    core,
    await named("Last", [...same.slice(1), right, "A new line.", "And one more."]),
  );
  expect((await core.olderVersionOf(last.id))?.id).toBe(middle.document.id);

  await core.deleteDocument(middle.document.id);
  expect((await core.olderVersionOf(last.id))?.id).toBe(report.id);
  await core.assignDocumentGroup(last.id, coast.id);
  await press({ kind: "file", documentId: last.id });
  expect(await core.olderVersionOf(last.id)).toBeNull();

  const linkedFolder = join(files, "Linked");
  await writeSourceFile(linkedFolder, "Linked draft.docx", word([...same, right, "Linked."]));
  await core.addLinkedFolder(linkedFolder);
  await settled(core);
  const linked = (await core.listDocuments()).find(({ name }) => name === "Linked draft");
  expect(linked?.linkedFolderId).not.toBeNull();
  expect(await core.olderVersionOf(linked?.id ?? "")).toBeNull();
  expect(wrong).not.toBe(right);
}, 120_000);

test("a newer version of a Document that results rest on is offered as its version, with no check of it to make", async () => {
  const { same, wrong } = TEXTS.en;
  const facts = [...same, wrong].join("\n\n");
  const { core, files, checked } = await checkedFilesCore(facts, () => "supported");
  const { document } = await checked(await writeSourceFile(files, "Letter.docx", word([wrong])));
  const source = (await core.listDocuments()).find(({ id }) => id !== document.id);
  const added = await addFile(
    core,
    await writeSourceFile(files, "Harbour facts v2.md", `${facts}\n\nThe slipway closes in May.`),
  );
  expect((await core.olderVersionOf(added.id))?.id).toBe(source?.id);
  expect(
    await core.makeNewVersion({ documentId: source?.id ?? "", addedId: added.id }),
  ).toMatchObject({ checked: false });
  await settled(core);
  const [row] = await core.checkStates([{ kind: "file", documentId: document.id }]);
  expect(row).toMatchObject({ kind: "checked", outdated: 1 });
}, 60_000);

test("when it can't be done, or undone, nothing changes and the reason is said", async () => {
  const { same, right } = TEXTS.en;
  const { core, files, report, path } = await checkedReport(TEXTS.en);
  const draft = await writeSourceFile(files, "Draft.docx", word([...same, right]));
  const added = await addFile(core, draft);
  const made = await core.makeNewVersion({ documentId: report.id, addedId: added.id });
  await settled(core);
  await rm(path);
  await expect(
    core.takeBackNewVersion({ documentId: report.id, addedId: added.id, before: made.before }),
  ).rejects.toThrow("The older file isn’t there any more, so the new version stays.");
  expect((await core.listDocuments()).filter((each) => each.kind === "docx")).toHaveLength(1);

  const next = await writeSourceFile(files, "Next.docx", word([...same, "Next."]));
  const then = await addFile(core, next);
  await rm(next);
  await expect(core.makeNewVersion({ documentId: report.id, addedId: then.id })).rejects.toThrow(
    "That file can’t be the new version of this Document.",
  );
  await expect(core.makeNewVersion({ documentId: report.id, addedId: report.id })).rejects.toThrow(
    "That file can’t be the new version of this Document.",
  );
  expect((await core.listDocuments()).filter((each) => each.kind === "docx")).toHaveLength(2);
}, 120_000);
