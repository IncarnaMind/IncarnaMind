/**
 * A workbook with a sheet whose part is missing, cut short or won't inflate, as a damaged copy of a
 * file Excel, LibreOffice or openpyxl saved has one (#3963): its other sheets are read, the sheet
 * is named as not read whole in the Library and to an agent, and a workbook none of whose sheets
 * could be read fails as a damaged file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import type { Document } from "../../src/core/api";
import { documentFix } from "../../src/renderer/src/documentFix";
import { translate } from "../../src/shared/i18n";
import { unreadPartsText } from "../../src/shared/unreadFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { structured } from "../helpers/handedFiles";
import { replyingModel } from "../helpers/models";
import { brokenRow, corrupted, cutAfterRow, gone, withParts } from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const fixture = (path: string) => readFileSync(join(FIXTURES, path));
const SHEET1 = "xl/worksheets/sheet1.xml";
const SHEET2 = "xl/worksheets/sheet2.xml";
const ledger = fixture("workbooks/rows-out-of-view.xlsx");
const ledgerZh = fixture("workbooks/rows-out-of-view-zh.xlsx");
const dcf = fixture("workbooks/dcf.xlsx");
const cedar = fixture("comparisons/Cedar Q3 2026 final.xlsx");

const BOOKS = {
  "ledger, a sheet gone.xlsx": withParts(ledger, { [SHEET2]: gone }),
  "台账，工作表损坏.xlsx": corrupted(ledgerZh, SHEET2),
  "DCF, cut short.xlsx": withParts(dcf, { [SHEET2]: cutAfterRow(3) }),
  "DCF, a broken row.xlsx": withParts(dcf, { [SHEET2]: brokenRow(4) }),
  "Cedar, damaged.xlsx": corrupted(cedar, SHEET1),
  "ledger, no sheets.xlsx": withParts(ledger, { [SHEET1]: gone, [SHEET2]: gone }),
};

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const words = (doc: Document, language: "en" | "zh-CN") =>
  doc.unreadParts ? unreadPartsText(doc.unreadParts, (key, p) => translate(language, key, p)) : "";

test("a damaged sheet is named where the Library and an agent say what wasn't read; the rest is read", {
  timeout: 120_000,
}, async () => {
  const { core } = await startAgentsCore(replyingModel("ok"));
  const sources = await createSourceFolder();
  const added = await addAndProcess(
    core,
    await Promise.all(
      Object.entries(BOOKS).map(([name, bytes]) => writeSourceFile(sources, name, bytes)),
    ),
  );
  const byName = (name: string) => {
    const doc = added.find((each) => `${each.name}.xlsx` === name);
    if (!doc) throw new Error(`No ${name}`);
    return doc;
  };

  // openpyxl's file without its second sheet's part: it was left out without a word.
  const goneSheet = byName("ledger, a sheet gone.xlsx");
  expect(goneSheet.status).toBe("ready");
  expect(goneSheet.unreadParts?.damagedSheets).toEqual(["Filtered"]);
  expect(words(goneSheet, "en")).toBe(
    "“Filtered”: couldn’t be read whole, the file may be damaged",
  );
  expect(words(goneSheet, "zh-CN")).toBe("“Filtered”：未能完整读取，文件可能已损坏");

  // A sheet that won't inflate failed the whole workbook: now its other sheet is read.
  const broken = byName("台账，工作表损坏.xlsx");
  expect(broken.status).toBe("ready");
  expect(broken.unreadParts?.damagedSheets).toEqual(["筛选"]);
  expect(words(broken, "zh-CN")).toBe("“筛选”：未能完整读取，文件可能已损坏");
  expect((await core.readDocumentText(broken.id)).pages[0]?.text).toContain("房租\t1200");

  // LibreOffice's file cut short inside its second sheet: the rows before the cut are kept.
  const cut = byName("DCF, cut short.xlsx");
  expect(cut.status).toBe("ready");
  expect(cut.unreadParts?.damagedSheets).toEqual(["DCF"]);
  const pages = (await core.readDocumentText(cut.id)).pages.map((page) => page.text).join("\n");
  expect(pages).toContain("DCF ($m)");
  expect(pages).not.toContain("EBITDA\t");

  // A row broken mid-way in a part that still ends whole: the rows before it kept, the sheet named.
  const brokenAt = byName("DCF, a broken row.xlsx");
  expect(brokenAt.status).toBe("ready");
  expect(brokenAt.unreadParts?.damagedSheets).toEqual(["DCF"]);
  const kept = (await core.readDocumentText(brokenAt.id)).pages.map((page) => page.text).join("\n");
  expect(kept).toContain("DCF ($m)");
  expect(kept).not.toContain("EBITDA\t");

  // Excel's file of one sheet that won't inflate, and a file with no sheet parts: damaged files.
  for (const name of ["Cedar, damaged.xlsx", "ledger, no sheets.xlsx"]) {
    const doc = byName(name);
    expect(doc.status, name).toBe("failed");
    expect(doc.failure?.reason, name).toBe("unreadable");
    const fix = documentFix(doc);
    expect(fix?.reason, name).toBe("library.fix.damaged");
    expect(translate("en", "library.fix.damaged")).toBe(
      "Damaged file: save a copy from its app, then add it",
    );
    expect(translate("zh-CN", "library.fix.damaged")).toBe(
      "文件已损坏：在它的应用中另存一份，再添加副本",
    );
  }

  // An agent reading the file is told the sheet wasn't read whole.
  const folder = await core.createLibraryGroup({ name: "Books", description: "" });
  await core.assignDocumentGroup(goneSheet.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectLegacyAgent(launch);
  const read = structured<{ notRead?: string }>(
    await agent.callTool({ name: "read_passages", arguments: { folderId: folder.id } }),
  );
  expect(read.notRead).toBe(
    `Read in part: "ledger, a sheet gone" (The sheet "Filtered" couldn't be read whole: the file may be damaged).`,
  );
  core.close();
});
