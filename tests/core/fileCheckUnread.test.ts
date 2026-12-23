/**
 * A file's check says which files where it looked couldn't be read, as a Note's does (#5038), and
 * names none that a Folder the check isn't filed in keeps inside.
 */
import { beforeAll, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { lockedPdf } from "../helpers/lockedPdf";
import { xlsxOf } from "../helpers/office";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

test("a file's check names the files of its Folder it couldn't read, and none another Folder keeps inside", async () => {
  const { core, files, coast, checked } = await checkedFilesCore(
    "# Harbour facts\n\nThe harbour has two berths.\n",
    () => "not found",
  );
  const staff = await core.createLibraryGroup({ name: "Staff", description: "Pay." });
  const locked = async (name: string, folderId: string) => {
    const [document] = await addAndProcess(core, [
      await writeSourceFile(files, name, lockedPdf(["Dues rise in May."], "harbour")),
    ]);
    if (document) await core.assignDocumentGroup(document.id, folderId);
  };
  await locked("Harbour dues.pdf", coast.id);
  await locked("Staff pay.pdf", staff.id);
  await core.updateLibraryGroup(staff.id, { name: "Staff", description: "Pay.", keepInside: true });

  const { document } = await checked(
    await writeSourceFile(files, "Report.md", "Harbour dues rise in May 2026.\n"),
  );
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId: document.id });
  if (!checkDoc) throw new Error("No check.");
  const { evaluation } = evaluateFileCheck(checkDoc, {
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId: coast.id,
  });
  expect(evaluation.unread.map(({ name, reason }) => ({ name, reason }))).toEqual([
    { name: "Harbour dues.pdf", reason: "password" },
  ]);
  expect(evaluation.state?.unread).toBe(1);
});

// protects=a file read in part isn't among the sources its own check couldn't read, so its sentences that hold read as checked, while an unread file beside it is still named (#5038); fails_when=a workbook with a hidden sheet names itself and stays amber, or the locked PDF isn't named; no_claim=where the workbook's own hidden sheet is said.
test.each([
  { beside: "nothing unread", locked: false, unread: [], kind: "checked" },
  { beside: "a locked PDF", locked: true, unread: ["Harbour dues.pdf"], kind: "needs-look" },
])("a workbook with a hidden sheet isn't its own unread source: $beside", async (given) => {
  const berths = "The harbour has two berths.";
  const { core, files, coast, checked } = await checkedFilesCore(
    `# Harbour facts\n\n${berths}\n`,
    () => "supported",
  );
  if (given.locked) {
    const [document] = await addAndProcess(core, [
      await writeSourceFile(files, "Harbour dues.pdf", lockedPdf(["Dues rise in May."], "harbour")),
    ]);
    if (document) await core.assignDocumentGroup(document.id, coast.id);
  }
  const { document } = await checked(
    await writeSourceFile(
      files,
      "Report.xlsx",
      xlsxOf([
        { name: "Harbour", rows: [["Fact"], [berths]] },
        { name: "Old", state: "hidden", rows: [["Fact"], ["The harbour had one berth."]] },
      ]),
    ),
  );
  expect((await core.listUnreadFiles(null)).map(({ name }) => name)).toContain("Report.xlsx");
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId: document.id });
  if (!checkDoc) throw new Error("No check.");
  const { evaluation } = evaluateFileCheck(checkDoc, {
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId: coast.id,
  });
  expect(evaluation.claims.map(({ check }) => check.state)).toContain("supported");
  expect(evaluation.unread.map(({ name }) => name)).toEqual(given.unread);
  expect(evaluation.state?.kind).toBe(given.kind);
});
