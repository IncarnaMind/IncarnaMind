/**
 * A workbook with a sheet whose part is missing, cut short or won't inflate, as a damaged copy of a
 * file Excel, LibreOffice or openpyxl saved has one (#3963): its other sheets are read, the sheet
 * is named as not read whole in the Library and to an agent, and a workbook none of whose sheets
 * could be read fails as a damaged file.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { Document } from "../../src/core/api";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { documentFix } from "../../src/renderer/src/documentFix";
import { translate } from "../../src/shared/i18n";
import { unreadPartsText } from "../../src/shared/unreadFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { structured } from "../helpers/handedFiles";
import { replyingModel } from "../helpers/models";
import {
  brokenRow,
  corrupted,
  cutAfterRow,
  gone,
  lastRowUnclosed,
  sheetsHidden,
  withParts,
} from "../helpers/workbookParts";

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
  "DCF, an unclosed row.xlsx": withParts(dcf, { [SHEET2]: lastRowUnclosed }),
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

  // The last row left open in a part that otherwise ends whole: the rows before it kept, the sheet named.
  const unclosed = byName("DCF, an unclosed row.xlsx");
  expect(unclosed.status).toBe("ready");
  expect(unclosed.unreadParts?.damagedSheets).toEqual(["DCF"]);
  const before = (await core.readDocumentText(unclosed.id)).pages
    .map((page) => page.text)
    .join("\n");
  expect(before).toContain("EBITDA\t");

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

test("a changed workbook whose new version has a newly damaged sheet keeps its last good version searched", {
  timeout: 120_000,
}, async () => {
  const { core } = await startAgentsCore(replyingModel("ok"));
  const library = await createSourceFolder();
  const goodPath = await writeSourceFile(library, "DCF.xlsx", dcf);
  const brokenBefore = withParts(dcf, { [SHEET2]: brokenRow(4) });
  const brokenPath = await writeSourceFile(library, "DCF, broken before.xlsx", brokenBefore);
  const noSheets = withParts(dcf, { [SHEET1]: gone, [SHEET2]: gone });
  const failedPath = await writeSourceFile(library, "DCF, failed before.xlsx", noSheets);
  const linked = await linkAndProcess(core, library);
  const good = documentAt(linked, goodPath);
  const damaged = documentAt(linked, brokenPath);
  const failed = documentAt(linked, failedPath);
  expect(good).toMatchObject({ status: "ready", contentHash: sha256(dcf) });
  expect(failed).toMatchObject({ status: "failed", failure: { reason: "unreadable" } });

  // The good file's DCF sheet now breaks at row 4: its rows after that, EBITDA among them, would go.
  await writeFile(goodPath, withParts(dcf, { [SHEET2]: brokenRow(4) }));
  // The file damaged before changes, its damage in the same sheet: that version is read.
  const brokenLater = withParts(dcf, { [SHEET2]: brokenRow(6) });
  await writeFile(brokenPath, brokenLater);
  // The file no version of which was read gets one with a damaged sheet: that version is read.
  await writeFile(failedPath, brokenBefore);
  await core.reconcileDocuments();
  const after = await waitForProcessing(core, [good.id, damaged.id, failed.id]);

  const kept = after.find((each) => each.id === good.id);
  expect(kept).toMatchObject({
    status: "failed",
    failure: { reason: "unreadable" },
    contentHash: sha256(dcf),
  });
  expect(kept && documentFix(kept)?.reason).toBe("library.fix.damaged");
  const keptText = (await core.readDocumentText(good.id)).pages.map((page) => page.text).join("\n");
  expect(keptText).toContain("EBITDA\t");
  const found = await core.searchPassages("EBITDA", { mode: "keyword" });
  expect(found.some((hit) => hit.documentId === good.id)).toBe(true);

  expect(after.find((each) => each.id === damaged.id)).toMatchObject({
    status: "ready",
    contentHash: sha256(brokenLater),
    unreadParts: expect.objectContaining({ damagedSheets: ["DCF"] }),
  });
  expect(after.find((each) => each.id === failed.id)).toMatchObject({
    status: "ready",
    contentHash: sha256(brokenBefore),
    unreadParts: expect.objectContaining({ damagedSheets: ["DCF"] }),
  });
  core.close();
});

test("a workbook read before, its sheet cut short, is read again from the same bytes and keeps its text", {
  timeout: 120_000,
}, async () => {
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir);
  const sources = await createSourceFolder();
  const cut = withParts(dcf, { [SHEET2]: cutAfterRow(3) });
  const [book] = await addAndProcess(first, [
    await writeSourceFile(sources, "DCF, cut short.xlsx", cut),
  ]);
  if (!book) throw new Error("Nothing was added.");
  first.close();
  // As an older version left it: ready, the sheet cut short not named.
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("UPDATE documents SET processing_version = ?, unread_parts = NULL WHERE id = ?", [
      BigInt(PROCESSING_VERSION - 1),
      book.id,
    ]);
  } finally {
    db.close();
  }

  const second = startCore(dataDir);
  const [read] = await waitForProcessing(second, [book.id]);
  expect(read).toMatchObject({
    status: "ready",
    failure: null,
    contentHash: sha256(cut),
    unreadParts: expect.objectContaining({ damagedSheets: ["DCF"] }),
  });
  second.close();
});

test("turning off the reading of hidden sheets takes their text out of search, a sheet newly damaged too", {
  timeout: 120_000,
}, async () => {
  const { core } = await startAgentsCore(replyingModel("ok"));
  const library = await createSourceFolder();
  const hidden = { "xl/workbook.xml": sheetsHidden(["Assumptions"]) };
  const path = await writeSourceFile(library, "DCF.xlsx", withParts(dcf, hidden));
  const [doc] = await linkAndProcess(core, library);
  if (!doc) throw new Error("Nothing was linked.");
  const found = async () =>
    (await core.searchPassages("Shares outstanding", { mode: "keyword" })).some(
      (hit) => hit.documentId === doc.id,
    );
  expect(await found()).toBe(false);
  await core.readHiddenSheets(doc.id, true);
  await waitForProcessing(core, [doc.id]);
  expect(await found()).toBe(true);

  // The file changes, its DCF sheet now broken at row 4: that version replaces nothing.
  const damaged = withParts(dcf, { ...hidden, [SHEET2]: brokenRow(4) });
  await writeFile(path, damaged);
  await core.reconcileDocuments();
  const [kept] = await waitForProcessing(core, [doc.id]);
  expect(kept).toMatchObject({ status: "failed", contentHash: sha256(withParts(dcf, hidden)) });

  // The User takes the hidden sheets back: their text goes, damaged file or not.
  await core.readHiddenSheets(doc.id, false);
  const [read] = await waitForProcessing(core, [doc.id]);
  expect(read).toMatchObject({
    status: "ready",
    contentHash: sha256(damaged),
    unreadParts: expect.objectContaining({ hiddenSheets: ["Assumptions"], damagedSheets: ["DCF"] }),
  });
  expect(await found()).toBe(false);
  core.close();
});
