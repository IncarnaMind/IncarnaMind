/**
 * Verify a workbook someone else built (#3278): the User picks a sheet, or a range of it, or every
 * sheet (#3412), and it becomes a Note of tables, each row with a typed-in number a claim on what
 * it shows, each formula worked out again and the saved results that differ kept with the Note.
 * Which cell is typed in and which a formula comes from the file's structure.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  type Core,
  MIND_SETTINGS_FIELD,
} from "../../src/core";
import { FIND_WORKBOOK_CLAIMS_INSTRUCTIONS } from "../../src/core/answers/checks/claims";
import {
  everySentence,
  markedSentences,
  markSentence,
} from "../../src/core/answers/checks/sentences";
import {
  fileCheckLines,
  fingerprintOf,
  judgedNow,
  liveSheetText,
  resolveWorkbookBasisFromBlocks,
  standsOn,
  workbookCellsOf,
} from "../../src/core/answers/checks/standing";
import { tableClaim, workbookCellHeadings } from "../../src/core/answers/checks/verifyTables";
import {
  MOST_TYPED_NUMBERS,
  MOST_WORKBOOK_ITEMS,
} from "../../src/core/answers/checks/verifyWorkbook";
import { readRecord } from "../../src/core/checkRecord/read";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { citationState } from "../../src/shared/citations";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { readMindCheck, writeMindCheck } from "../../src/shared/mindCheck";
import { verificationOf, writeVerification } from "../../src/shared/verification";
import { workbookItemKey } from "../../src/shared/workbookTable";
import { connectLegacyAgent } from "../helpers/agents";
import { checkGenerate, checkReply, listedSentences, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { xlsxPackage } from "../helpers/office";

/** A plan with two years of typed-in costs, each total a formula, and one total whose saved result is wrong. */
function planWorkbook(): WorkbookBuilder {
  const book = new WorkbookBuilder();
  book
    .sheet("Plan")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("C1", "2027")
    .text("A2", "Rent")
    .number("B2", 14000)
    .number("C2", 14000)
    .text("A3", "Salaries")
    .number("B3", 41500)
    .number("C3", 43000)
    .text("A4", "Total")
    .formula("B4", "SUM(B2:B3)", 55500)
    .formula("C4", "SUM(C2:C3)", 58000);
  book.sheet("Notes").text("A1", "Prepared by the finance team.");
  return book;
}

const RENT_2026 = "Rent — 2026: 14000";
const RENT_2027 = "Rent — 2027: 14000";
const SALARIES_2026 = "Salaries — 2026: 41500";
const SALARIES_2027 = "Salaries — 2027: 43000";

async function setUp(
  plans: Record<string, Plan> = {
    [RENT_2026]: { verdict: "supported" },
    [RENT_2027]: { verdict: "supported" },
    [SALARIES_2026]: { verdict: "supported" },
    [SALARIES_2027]: { verdict: "supported" },
  },
  options?: { sort?: (prompt: string) => string | undefined },
) {
  const sorted: string[][] = [];
  const sortPrompts: string[] = [];
  const sortSystems: string[] = [];
  const checkPrompts: string[] = [];
  const answer = checkGenerate(plans);
  const model = scriptedModel(
    (call: ModelCall) => {
      checkPrompts.push(call.prompt);
      return checkReply(call, plans);
    },
    {
      generate: (call) => {
        if (call.question === "find-claims") {
          sortPrompts.push(call.prompt);
          sortSystems.push(call.system);
          sorted.push(listedSentences(call.prompt).map(({ text }) => text));
          const custom = options?.sort?.(call.prompt);
          if (custom !== undefined) return { text: custom };
        }
        return answer(call);
      },
    },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Costs.md", "# Costs\n\nRent is 14,000 a year.\n"),
  ]);
  const path = await writeSourceFile(sources, "Budget.xlsx", planWorkbook().xlsx());
  return { core, path, sorted, sortPrompts, sortSystems, checkPrompts, sources };
}

async function tableOf(core: Core, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const blocks: JSONContent[] = readMind(client).toJSON().content ?? [];
  return { client, blocks };
}

describe("Verify a workbook", () => {
  test("without a sheet, its sheets are listed with what each holds, and nothing is made", async () => {
    const { core, path } = await setUp();

    const result = await core.verifyDocument({ path });

    expect(result).toMatchObject({
      ok: false,
      reason: "choose-sheet",
      sheets: [
        { name: "Plan", rows: 4, typed: 4, formulas: 2 },
        { name: "Notes", rows: 1, typed: 0, formulas: 0 },
      ],
    });
    expect((await core.listMinds()).length).toBe(0);
  });

  test("a sheet becomes a Note of one table; its formulas are worked out again and the one that differs is kept", async () => {
    const { core, path } = await setUp();

    const result = await core.verifyDocument({ path, sheet: "Plan" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client, blocks } = await tableOf(core, result.mind.id);

    expect(blocks.map((block) => block.type)).toEqual(["heading", "table"]);
    expect(blocks[0]?.content?.[0]?.text).toBe("Plan");
    const rows = blocks[1]?.content ?? [];
    expect(
      rows.map((row) => row.content?.map((cell) => cell.content?.[0]?.content?.[0]?.text)),
    ).toEqual([
      ["Item", "2026", "2027"],
      ["Rent", "14000", "14000"],
      ["Salaries", "41500", "43000"],
      ["Total", "55500", "58000"],
    ]);
    const verification = verificationOf(client.doc);
    expect(verification?.workbook).toMatchObject({
      sheet: "Plan",
      range: null,
      checked: 2,
      unchecked: 0,
      differs: [{ cell: "C4", saved: "58000", worked: "57000" }],
    });
    expect(verification?.workbook?.formulaBlocks).toHaveLength(2);
    expect(Object.keys(verification?.pages ?? {}).length).toBeGreaterThan(8);
  });

  test("only the rows with typed-in numbers are claims: a formula's number is the workbook's own working", async () => {
    const { core, path, sorted } = await setUp();
    const result = await core.verifyDocument({ path, sheet: "Plan" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);

    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: result.mind.id })).kind,
    ).toBe("found");

    // Formula cells on the formula-only Total row (B4, C4) are excluded; non-formula text cells emit (#3920).
    expect(sorted.flat()).toEqual([
      "Plan",
      "Item: Rent",
      RENT_2026,
      RENT_2027,
      "Item: Salaries",
      SALARIES_2026,
      SALARIES_2027,
      "Item: Total",
    ]);
  });

  test("a range checks only its cells", async () => {
    const { core, path } = await setUp();

    const result = await core.verifyDocument({ path, sheet: "Plan", range: "A1:B4" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client, blocks } = await tableOf(core, result.mind.id);

    expect(blocks[0]?.content?.[0]?.text).toBe("Plan!A1:B4");
    expect(blocks[1]?.content?.[0]?.content).toHaveLength(2);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      range: "A1:B4",
      checked: 1,
      differs: [],
    });
  });

  test("a sheet the workbook doesn't have, or a range that isn't one, is refused", async () => {
    const { core, path } = await setUp();

    expect(await core.verifyDocument({ path, sheet: "Missing" })).toEqual({
      ok: false,
      reason: "range",
    });
    expect(await core.verifyDocument({ path, sheet: "Plan", range: "B2-C9" })).toEqual({
      ok: false,
      reason: "range",
    });
    expect((await core.listMinds()).length).toBe(0);
  });

  test("a workbook that can't be read says so, and a sheet of formulas only is still checked", async () => {
    const { core, sources } = await setUp();
    const broken = await writeSourceFile(sources, "Broken.xlsx", "this is not a workbook");
    expect(await core.verifyDocument({ path: broken })).toEqual({
      ok: false,
      reason: "unreadable",
    });

    const book = new WorkbookBuilder();
    book.sheet("Calc").number("A1", 2).formula("B1", "A1*3", 7).formula("C1", "A1+1", 3);
    const only = await writeSourceFile(sources, "Formulas.xlsx", book.xlsx());
    const result = await core.verifyDocument({ path: only, sheet: "Calc" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client } = await tableOf(core, result.mind.id);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      checked: 2,
      differs: [{ cell: "B1", saved: "7", worked: "6" }],
    });
  });

  test("a range with more typed-in numbers or checkable items than one check takes is refused with accurate counts and copy", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Log");
    for (let row = 1; row <= 1001; row++)
      sheet.text(`A${row}`, `Entry ${row}`).number(`B${row}`, row);
    const path = await writeSourceFile(sources, "Log.xlsx", book.xlsx());

    expect(await core.verifyDocument({ path, sheet: "Log" })).toEqual({
      ok: false,
      reason: "too-many",
      typed: 1001,
      most: MOST_TYPED_NUMBERS,
    });
    const smaller = await core.verifyDocument({ path, sheet: "Log", range: "A1:B50" });
    expect(smaller.ok).toBe(true);

    // Preserves main's admission bar: 400 rows × (1 label + 2 typed numbers) = 800 typed numbers + 400 labels (1,200 items) IS admitted (#3920).
    const admitted = new WorkbookBuilder();
    const admittedSheet = admitted.sheet("Model");
    for (let row = 1; row <= 400; row++) {
      admittedSheet
        .text(`A${row}`, `Metric ${row}`)
        .number(`B${row}`, row)
        .number(`C${row}`, row * 2);
    }
    const admittedPath = await writeSourceFile(sources, "Model800.xlsx", admitted.xlsx());
    expect((await core.verifyDocument({ path: admittedPath, sheet: "Model" })).ok).toBe(true);

    // 1,001 text rows (0 typed numbers, plus 1 header row) hits the 1,000 cap with kind: "items" — never called "typed-in numbers".
    const textOnly = new WorkbookBuilder();
    const textSheet = textOnly.sheet("Findings");
    textSheet.text("A1", "Item").text("B1", "Finding");
    for (let row = 2; row <= 1002; row++) {
      textSheet.text(`A${row}`, `Item ${row}`).text(`B${row}`, `Finding ${row}`);
    }
    const textPath = await writeSourceFile(sources, "Findings1001.xlsx", textOnly.xlsx());
    expect(await core.verifyDocument({ path: textPath, sheet: "Findings" })).toEqual({
      ok: false,
      reason: "too-many",
      typed: 1001,
      most: MOST_TYPED_NUMBERS,
      kind: "items",
    });

    // 1,000 rows × (1 typed number + 6 text cells) = 7,000 emitted items -> rejected at MOST_WORKBOOK_ITEMS (4,000) with kind: "items" (#3920).
    const wide = new WorkbookBuilder();
    const wideSheet = wide.sheet("Wide");
    for (let row = 1; row <= 1000; row++) {
      wideSheet
        .number(`A${row}`, row)
        .text(`B${row}`, `Label ${row}`)
        .text(`C${row}`, `Dept ${row}`)
        .text(`D${row}`, `Owner ${row}`)
        .text(`E${row}`, `Region ${row}`)
        .text(`F${row}`, `Status ${row}`)
        .text(`G${row}`, `Note ${row}`);
    }
    const widePath = await writeSourceFile(sources, "Wide.xlsx", wide.xlsx());
    expect(await core.verifyDocument({ path: widePath, sheet: "Wide" })).toEqual({
      ok: false,
      reason: "too-many",
      typed: 7000,
      most: MOST_WORKBOOK_ITEMS,
      kind: "items",
    });
    expect(
      (await core.verifyDocument({ path: widePath, sheet: "Wide", range: "A1:G100" })).ok,
    ).toBe(true);

    // EN and ZH copy for kind: "items" never calls labels/items "typed-in numbers" / "手动输入的数字".
    for (const key of [
      "verify.refused.tooManyItems",
      "agents.handOver.unread.too-many-items",
    ] as const) {
      const en = translate("en", key, { typed: "7,000", most: "4,000" });
      const zh = translate("zh-CN", key, { typed: "7,000", most: "4,000" });
      expect(en).toContain("7,000");
      expect(en).toContain("4,000");
      expect(en).not.toContain("typed-in numbers");
      expect(zh).toContain("7,000");
      expect(zh).toContain("4,000");
      expect(zh).not.toContain("手动输入的数字");
    }
  });

  test("a sheet with nothing to check says so", async () => {
    const { core, path } = await setUp();

    expect(await core.verifyDocument({ path, sheet: "Notes" })).toEqual({
      ok: false,
      reason: "no-text",
    });
  });

  // protects=a workbook a program wrote, which saves no formula results, still has its formulas worked out and shown (#3412); fails_when=a formula with no saved result is counted unchecked or left blank, or a cell after one that can't be worked out shows a guess
  test("a formula the file saved no result for is worked out and shown; one that can't be worked out, and a cell after it, say so and show nothing", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book
      .sheet("Model")
      .text("A1", "Item")
      .text("B1", "Value")
      .text("A2", "Tonnes")
      .number("B2", 3450)
      .text("A3", "Price")
      .number("B3", 700)
      .text("A4", "Cost")
      .formula("B4", "B2*B3", null)
      .text("A5", "Looked up")
      .formula("B5", "NOSUCHFUNCTION(B2)", null)
      .text("A6", "Twice that")
      .formula("B6", "B5*2", null);
    const path = await writeSourceFile(sources, "Model.xlsx", book.xlsx({ withoutResults: true }));

    const result = await core.verifyDocument({ path, sheet: "Model" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client, blocks } = await tableOf(core, result.mind.id);

    const rows = blocks[1]?.content ?? [];
    expect(
      rows.map((row) => row.content?.map((cell) => cell.content?.[0]?.content?.[0]?.text ?? "")),
    ).toEqual([
      ["Item", "Value"],
      ["Tonnes", "3450"],
      ["Price", "700"],
      ["Cost", "2415000"],
      ["Looked up", ""],
      ["Twice that", ""],
    ]);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      checked: 0,
      unsaved: 1,
      unchecked: 2,
      differs: [],
    });
  });

  // protects=a cell with no saved result after a formula that can't be worked out shows nothing though a cell between them has a saved result (#3412); fails_when=the saved value in between stands in, and the last cell shows a figure and counts as worked out though its chain couldn't be
  test("a cell after a formula that can't be worked out shows nothing, though a cell between them saved a result", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book
      .sheet("Model")
      .text("A1", "Item")
      .text("B1", "Value")
      .text("A2", "Tonnes")
      .number("B2", 3450)
      .text("A3", "Looked up")
      .formula("B3", "NOSUCHFUNCTION(B2)", null)
      .text("A4", "Plus one")
      .formula("B4", "B3+1", 10)
      .text("A5", "Plus two")
      .formula("B5", "B4+1", null);
    const path = await writeSourceFile(sources, "Chain.xlsx", book.xlsx());

    const result = await core.verifyDocument({ path, sheet: "Model" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client, blocks } = await tableOf(core, result.mind.id);

    const rows = blocks[1]?.content ?? [];
    expect(
      rows.map((row) => row.content?.map((cell) => cell.content?.[0]?.content?.[0]?.text ?? "")),
    ).toEqual([
      ["Item", "Value"],
      ["Tonnes", "3450"],
      ["Looked up", ""],
      ["Plus one", "10"],
      ["Plus two", ""],
    ]);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      checked: 0,
      unsaved: 0,
      unchecked: 3,
      differs: [],
    });
  });

  // protects=a cell after a formula whose saved result is wrong is compared on its own formula (#3412); fails_when=it is worked from the wrong saved value, and a right cell is flagged as differing
  test("a cell after a formula whose saved result differs is worked from the value worked out, and only the wrong one is flagged", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book
      .sheet("Budget")
      .text("A1", "Line")
      .text("B1", "Value")
      .text("A2", "Tonnes")
      .number("B2", 3450)
      .text("A3", "Price")
      .number("B3", 700)
      .text("A4", "Cost")
      .formula("B4", "B2*B3", 2451000)
      .text("A5", "Discount")
      .number("B5", 0)
      .text("A6", "After discount")
      .formula("B6", "B4-B5", 2415000);
    const path = await writeSourceFile(sources, "Budget 2026.xlsx", book.xlsx());

    const result = await core.verifyDocument({ path, sheet: "Budget" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client } = await tableOf(core, result.mind.id);

    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      checked: 2,
      differs: [{ cell: "B4", saved: "2451000", worked: "2415000" }],
    });
  });

  // protects=no mark sits beside a figure the check never judged (#3412): a row of a formula's result and a note is no claim, and each typed-in cell in a row is judged with the row's formula total in context (#3920); fails_when=a formula-only row is sorted as a claim, or a row's formula total is hidden from a typed cell's check context
  test("a row whose number is a formula's result is no claim, even with a note beside it; a row with typed-in numbers is judged per cell with its total in context", async () => {
    const { core, sorted, checkPrompts, sources } = await setUp({
      [RENT_2026]: { verdict: "supported" },
      [RENT_2027]: { verdict: "supported" },
    });
    const book = new WorkbookBuilder();
    book
      .sheet("Plan")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("C1", "2027")
      .text("D1", "Total")
      .text("E1", "Note")
      .text("A2", "Rent")
      .number("B2", 14000)
      .number("C2", 14000)
      .formula("D2", "B2+C2", 28000)
      .text("A3", "Rent next year")
      .formula("C3", "C2", 14000)
      .text("E3", "Taken from the lease");
    const path = await writeSourceFile(sources, "Rent plan.xlsx", book.xlsx());

    const result = await core.verifyDocument({ path, sheet: "Plan" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: result.mind.id })).kind,
    ).toBe("found");

    // Row 2 (mixed row) emits every cell including formula D2; row 3 (formula-only) skips ONLY formula C3
    // while keeping non-formula text cells A3 and E3 ("Taken from the lease") (#3412, #3920).
    expect(sorted.flat()).toEqual([
      "Plan",
      "Item: Rent",
      RENT_2026,
      RENT_2027,
      "Rent — Total: 28000",
      "Item: Rent next year",
      "Rent next year — Note: Taken from the lease",
    ]);

    expect(
      (await core.verifyClaims({ requestId: crypto.randomUUID(), mindId: result.mind.id })).kind,
    ).toBe("checked");
    expect(checkPrompts.join("\n")).toContain("Total: 28000");
  });

  // protects=a whole workbook is checked in one call, each sheet its own table, within the check's one limit on typed-in numbers (#3412); fails_when=only one sheet is read, a differing cell doesn't name its sheet, or the limit is counted a sheet at a time
  test("every sheet at once: each with something to check is a table under its name, a differing cell names its sheet, and the limit counts every sheet's numbers together", async () => {
    const { core, sources } = await setUp();
    const book = planWorkbook();
    book.sheet("Inputs").text("A1", "Tonnes").number("B1", 3450);
    const path = await writeSourceFile(sources, "Plan and inputs.xlsx", book.xlsx());

    const result = await core.verifyDocument({ path, allSheets: true });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client, blocks } = await tableOf(core, result.mind.id);

    expect(blocks.map((block) => [block.type, block.content?.[0]?.text])).toEqual([
      ["heading", "Plan"],
      ["table", undefined],
      ["heading", "Inputs"],
      ["table", undefined],
    ]);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      sheet: "",
      checked: 2,
      differs: [{ cell: "Plan!C4", saved: "58000", worked: "57000" }],
    });

    const large = new WorkbookBuilder();
    for (const name of ["First", "Second"]) {
      const sheet = large.sheet(name);
      for (let row = 1; row <= 600; row++)
        sheet.text(`A${row}`, `Entry ${row}`).number(`B${row}`, row);
    }
    const both = await writeSourceFile(sources, "Two logs.xlsx", large.xlsx());
    expect(await core.verifyDocument({ path: both, allSheets: true })).toEqual({
      ok: false,
      reason: "too-many",
      typed: 1200,
      most: MOST_TYPED_NUMBERS,
    });
    expect((await core.verifyDocument({ path: both, sheet: "First" })).ok).toBe(true);
  });

  // protects=a formula the file saved no result for shows what it works out to in its cell's own number format, as the file would show it (#3412); fails_when=a money or percent cell shows a plain number, or a cell with no format shows one
  test("a formula with no saved result shows what it works out to in its cell's number format, and one with none plainly", async () => {
    const { core, sources } = await setUp();
    const text = (ref: string, words: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
    const book = xlsxPackage({
      styles:
        '<numFmts count="1"><numFmt numFmtId="164" formatCode="£#,##0.00"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="10" applyNumberFormat="1"/></cellXfs>',
      sheets: [
        {
          name: "Costs",
          xml: `<sheetData><row r="1">${text("A1", "Item")}${text("B1", "Value")}</row><row r="2">${text("A2", "Rent")}<c r="B2"><v>14000</v></c></row><row r="3">${text("A3", "Insurance")}<c r="B3"><v>2200</v></c></row><row r="4">${text("A4", "Total")}<c r="B4" s="1"><f>B2+B3</f><v></v></c></row><row r="5">${text("A5", "Total again")}<c r="B5"><f>B2+B3</f></c></row><row r="6">${text("A6", "Insurance share")}<c r="B6" s="2"><f>B3/B4</f></c></row></sheetData>`,
        },
      ],
    });
    const path = await writeSourceFile(sources, "Costs.xlsx", book);

    const result = await core.verifyDocument({ path, sheet: "Costs" });
    if (!result.ok) throw new Error(`Not verified: ${result.reason}`);
    const { client, blocks } = await tableOf(core, result.mind.id);

    const rows = blocks[1]?.content ?? [];
    expect(
      rows.map((row) => row.content?.map((cell) => cell.content?.[0]?.content?.[0]?.text ?? "")),
    ).toEqual([
      ["Item", "Value"],
      ["Rent", "14000"],
      ["Insurance", "2200"],
      ["Total", "£16,200.00"],
      ["Total again", "16200"],
      ["Insurance share", "13.58%"],
    ]);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({ unsaved: 3, unchecked: 0 });
  });

  // protects=a workbook whose cells are all inline strings with figures written as text is listed, turned into a check Note, and its value cells read as claims, while an empty or notes-only sheet still says there is nothing to check (#3575, #3920); fails_when=a text-only workbook returns no-text, a headerless row with a text figure is swallowed as a header, or a notes-only / headers-only sheet is checked
  test("a sheet whose figures are written as text is checked as table cells; empty, header-only and single-column notes sheets still say nothing to check (#3575)", async () => {
    const CAP_CLAUSE = "Liability cap — Clause: Clause 12.1";
    const CAP_AMOUNT = "Liability cap — Amount: GBP 500,000";
    const NOTICE_CLAUSE = "Notice period — Clause: Clause 15.2";
    const NOTICE_AMOUNT = "Notice period — Amount: 14 days";
    const { core, sorted, sources } = await setUp({
      [CAP_CLAUSE]: { verdict: "supported" },
      [CAP_AMOUNT]: { verdict: "supported" },
      [NOTICE_CLAUSE]: { verdict: "supported" },
      [NOTICE_AMOUNT]: { verdict: "contradicted" },
    });
    const inline = (ref: string, words: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
    const book = xlsxPackage({
      sheets: [
        {
          name: "Schedule",
          xml: `<sheetData><row r="1">${inline("A1", "Term")}${inline("B1", "Clause")}${inline("C1", "Amount")}</row><row r="2">${inline("A2", "Liability cap")}${inline("B2", "Clause 12.1")}${inline("C2", "GBP 500,000")}</row><row r="3">${inline("A3", "Notice period")}${inline("B3", "Clause 15.2")}${inline("C3", "14 days")}</row></sheetData>`,
        },
        {
          name: "Headerless",
          xml: `<sheetData><row r="1">${inline("A1", "Revenue")}${inline("B1", "USD 1 million")}</row><row r="2">${inline("A2", "Liability cap")}${inline("B2", "GBP 500,000")}</row></sheetData>`,
        },
        {
          name: "HeadersOnly",
          xml: `<sheetData><row r="1">${inline("A1", "Term")}${inline("B1", "Amount")}</row></sheetData>`,
        },
        {
          name: "SingleColumnNotes",
          xml: `<sheetData><row r="1">${inline("A1", "Notes")}</row><row r="2">${inline("A2", "Prepared for internal review.")}</row></sheetData>`,
        },
      ],
    });
    const path = await writeSourceFile(sources, "Terms.xlsx", book);

    expect(await core.verifyDocument({ path })).toMatchObject({
      ok: false,
      reason: "choose-sheet",
      sheets: [
        { name: "Schedule", rows: 3, typed: 0, formulas: 0, textRows: 2 },
        { name: "Headerless", rows: 2, typed: 0, formulas: 0, textRows: 2 },
        { name: "HeadersOnly", rows: 1, typed: 0, formulas: 0 },
        { name: "SingleColumnNotes", rows: 2, typed: 0, formulas: 0 },
      ],
    });

    expect(await core.verifyDocument({ path, sheet: "HeadersOnly" })).toEqual({
      ok: false,
      reason: "no-text",
    });
    // Single-column col-A text sheets hold checkable col-A items under #3920 and are not rejected as no-text.
    expect(await core.verifyDocument({ path, sheet: "SingleColumnNotes" })).toMatchObject({
      ok: true,
    });

    const verified = await core.verifyDocument({ path, sheet: "Schedule" });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id })).kind,
    ).toBe("found");
    expect(sorted.flat()).toEqual([
      "Schedule",
      "Term: Liability cap",
      CAP_CLAUSE,
      CAP_AMOUNT,
      "Term: Notice period",
      NOTICE_CLAUSE,
      NOTICE_AMOUNT,
    ]);

    const headerless = await core.verifyDocument({ path, sheet: "Headerless" });
    if (!headerless.ok) throw new Error(`Not verified: ${headerless.reason}`);
    const { blocks } = await tableOf(core, headerless.mind.id);
    expect(
      (blocks[1]?.content ?? []).map((row) =>
        row.content?.map((cell) => [cell.type, cell.content?.[0]?.content?.[0]?.text]),
      ),
    ).toEqual([
      [
        ["tableCell", "Revenue"],
        ["tableCell", "USD 1 million"],
      ],
      [
        ["tableCell", "Liability cap"],
        ["tableCell", "GBP 500,000"],
      ],
    ]);
  });

  // protects=a workbook's check hands the whole sheet (section headings, units and notes) to both the sort and the cell judge (#3506, #3920); fails_when=the sheet is omitted from verification, sort or claim prompts
  test("whole-sheet context reaches both sort and claim checks (#3506)", async () => {
    const { core, path, sortPrompts, sortSystems, checkPrompts } = await setUp(
      { [RENT_2026]: { verdict: "supported" } },
      {
        sort: (prompt) => {
          const replies: Record<string, string> = {};
          for (const { number, text } of listedSentences(prompt)) {
            replies[String(number)] = text === RENT_2026 ? "claim" : "no";
          }
          return JSON.stringify(replies);
        },
      },
    );

    const verified = await core.verifyDocument({ path, sheet: "Plan" });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    const { client } = await tableOf(core, verified.mind.id);
    expect(verificationOf(client.doc)?.sheets).toMatchObject({
      1: expect.stringContaining("Row 2: Rent | 14000 | 14000"),
    });

    const found = await core.findClaims({
      requestId: crypto.randomUUID(),
      mindId: verified.mind.id,
    });
    expect(found).toMatchObject({ kind: "found" });
    expect(sortSystems[0]).toBe(FIND_WORKBOOK_CLAIMS_INSTRUCTIONS);
    expect(sortSystems[0]).toContain("A row of a workbook's sheet");
    expect(sortPrompts.join("\n")).toContain('"sheets"');
    expect(sortPrompts.join("\n")).toContain("Row 2: Rent | 14000 | 14000");

    const checked = await core.verifyClaims({
      requestId: crypto.randomUUID(),
      mindId: verified.mind.id,
    });
    expect(checked).toMatchObject({ kind: "checked" });
    const joined = checkPrompts.join("\n");
    expect(joined).toContain("<sheet>");
    expect(joined).toContain(RENT_2026);
    expect(joined).not.toContain(`<sentence>\n${SALARIES_2026}`);
  });

  // protects=a workbook checked before whole-sheet context was added (no `sheets` held in its Verification) keeps every stored result and is not sent again on open (#3506); fails_when=a pre-upgrade workbook loses standing or re-checks already-checked cells
  test("a pre-upgrade workbook with no sheets in Verification keeps every result and sends nothing on re-check (#3506)", async () => {
    const { core, path, checkPrompts } = await setUp({
      [RENT_2026]: { verdict: "supported", quote: "Rent is 14,000 a year." },
      [RENT_2027]: { verdict: "supported", quote: "Rent is 14,000 a year." },
      [SALARIES_2026]: { verdict: "unsupported" },
      [SALARIES_2027]: { verdict: "unsupported" },
    });
    const verified = await core.verifyDocument({ path, sheet: "Plan" });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    const client = await connectToMind(core, verified.mind.id);
    const saved = verificationOf(client.doc);
    if (!saved) throw new Error("Verification missing.");
    // Strip `sheets` to simulate a workbook verified before #3506.
    const { sheets: _, ...preUpgrade } = saved;
    client.doc.transact(() => {
      writeVerification(client.doc.getMap(MIND_SETTINGS_FIELD), preUpgrade);
    });
    await client.settled();
    expect(verificationOf(client.doc)?.sheets).toBeUndefined();

    await core.findClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id });
    await core.verifyClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id });
    await client.settled();
    const callsAfterFirstCheck = checkPrompts.length;
    expect(callsAfterFirstCheck).toBeGreaterThan(0);

    // Every stored result's judgedWith matches judgedWithNow (no Needs re-check on open).
    const marks = markedSentences(client.doc.getXmlFragment("blocks"));
    expect(marks).toHaveLength(4);
    const { lines } = await core.judgedWithNow(verified.mind.id);
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    const shown = marks.map(({ check }) =>
      claimCheckShown(check, {
        footing: "not-yet-known",
        text: check.text,
        versions,
        folderId: null,
        scope: null,
        judgedWith: () => lines[check.id] ?? null,
      }),
    );
    expect(shown.map((s) => s.state)).toEqual([
      "supported",
      "supported",
      "unsupported",
      "unsupported",
    ]);
    expect(marks.every(({ check }) => check.judgedWith?.file === lines[check.id]?.file)).toBe(true);

    // Checking changed sentences does not re-send already-checked cells because all still stand.
    await core.checkMind({
      requestId: crypto.randomUUID(),
      mindId: verified.mind.id,
      mode: "changed",
    });
    const sentAfter = checkPrompts.slice(callsAfterFirstCheck).join("\n");
    expect(sentAfter).not.toContain(RENT_2026);
    expect(sentAfter).not.toContain(RENT_2027);
    expect(sentAfter).not.toContain(SALARIES_2026);
    expect(sentAfter).not.toContain(SALARIES_2027);
  });

  // protects=per-cell workbook standing uses sheet framing without static data rows so handing over v2 with one data row changed carries unchanged rows on that sheet while changing a sheet banner/unit row re-checks every row on that sheet and carries unchanged sibling sheets (#3506, #3920); fails_when=changing one data row invalidates every other data row on the sheet, or changing a sheet unit banner fails to re-check its rows
  test("next version carries unchanged data rows when one data row changes, and re-checks all rows on a sheet when its unit banner changes (#3506, #3920)", async () => {
    const checkCalls: string[] = [];
    const fiveRowBook = (row5Value: number, banner = "Operating costs:") => {
      const book = new WorkbookBuilder();
      book
        .sheet("Plan")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", banner)
        .text("A3", "Row1")
        .number("B3", 100)
        .text("A4", "Row2")
        .number("B4", 200)
        .text("A5", "Row3")
        .number("B5", 300)
        .text("A6", "Row4")
        .number("B6", 400)
        .text("A7", "Row5")
        .number("B7", row5Value);
      book
        .sheet("Sibling")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", "Keep1")
        .number("B2", 10)
        .text("A3", "Keep2")
        .number("B3", 20);
      return book;
    };
    const plans: Record<string, Plan> = {
      "Row1 — Amount: 100": { verdict: "supported", quote: "Row1 100." },
      "Row2 — Amount: 200": { verdict: "supported", quote: "Row2 200." },
      "Row3 — Amount: 300": { verdict: "supported", quote: "Row3 300." },
      "Row4 — Amount: 400": { verdict: "supported", quote: "Row4 400." },
      "Row5 — Amount: 500": { verdict: "supported", quote: "Row5 500 or 555." },
      "Row5 — Amount: 555": { verdict: "supported", quote: "Row5 500 or 555." },
      "Keep1 — Amount: 10": { verdict: "supported", quote: "Keep1 10." },
      "Keep2 — Amount: 20": { verdict: "supported", quote: "Keep2 20." },
    };
    const answer = checkGenerate(plans);
    const model = scriptedModel(
      (call: ModelCall) => {
        checkCalls.push(call.prompt);
        return checkReply(call, plans);
      },
      {
        generate: (call) => {
          if (call.question === "find-claims") {
            return {
              text: JSON.stringify(
                Object.fromEntries(
                  listedSentences(call.prompt).map(({ number }) => [number, "claim"]),
                ),
              ),
            };
          }
          checkCalls.push(call.prompt);
          return answer(call);
        },
      },
    );
    const env = await started([], { model });
    const srcDir = await createTempDataFolder();
    const [source] = await addAndProcess(env.core, [
      await writeSourceFile(
        srcDir,
        "Figures.txt",
        "Row1 100. Row2 200. Row3 300. Row4 400. Row5 500 or 555. Keep1 10. Keep2 20.",
      ),
    ]);
    if (!source) throw new Error("Source not added.");
    await env.core.assignDocumentGroup(source.id, env.coast.id);
    const agent = await connectLegacyAgent(env.writer.launch);
    try {
      const workDir = await createTempDataFolder();
      const path = await writeSourceFile(workDir, "Carry.xlsx", fiveRowBook(500).xlsx());
      const v1 = structured<Handed>(await handOver(agent, { path, folderId: env.coast.id }));
      expect(v1.status).toBe("checked");
      const v1Prompts = checkCalls.splice(0);
      expect(v1Prompts.some((p) => p.includes("Row1 — Amount: 100"))).toBe(true);
      expect(v1Prompts.some((p) => p.includes("Keep1 — Amount: 10"))).toBe(true);

      // Hand over v2 with ONLY data row Row5 changed on "Plan": Row1..Row4 and Sibling carry (P1-3a)!
      await writeSourceFile(workDir, "Carry.xlsx", fiveRowBook(555).xlsx());
      const v2 = structured<Handed>(await handOver(agent, { path, folderId: env.coast.id }));
      expect(v2.status).toBe("checked");
      const v2Sent = new Set(
        checkCalls.splice(0).map((p) => p.match(/<sentence>\n([^\n]+)\n<\/sentence>/)?.[1] ?? ""),
      );
      expect(v2Sent.has("Row1 — Amount: 100")).toBe(false);
      expect(v2Sent.has("Row2 — Amount: 200")).toBe(false);
      expect(v2Sent.has("Row3 — Amount: 300")).toBe(false);
      expect(v2Sent.has("Row4 — Amount: 400")).toBe(false);
      expect(v2Sent.has("Row5 — Amount: 555")).toBe(true);
      expect(v2Sent.has("Keep1 — Amount: 10")).toBe(false);
      expect(v2Sent.has("Keep2 — Amount: 20")).toBe(false);

      // Hand over v3 with non-unit section banner changed on "Plan": under the unified framing rule
      // (#3920), any non-figure row frames both its own sheet and sibling sheets!
      await writeSourceFile(workDir, "Carry.xlsx", fiveRowBook(555, "Admin costs:").xlsx());
      const v3 = structured<Handed>(await handOver(agent, { path, folderId: env.coast.id }));
      expect(v3.status).toBe("checked");
      const v3Sent = new Set(
        checkCalls.splice(0).map((p) => p.match(/<sentence>\n([^\n]+)\n<\/sentence>/)?.[1] ?? ""),
      );
      expect(v3Sent.has("Row1 — Amount: 100")).toBe(true);
      expect(v3Sent.has("Row2 — Amount: 200")).toBe(true);
      expect(v3Sent.has("Row3 — Amount: 300")).toBe(true);
      expect(v3Sent.has("Row4 — Amount: 400")).toBe(true);
      expect(v3Sent.has("Row5 — Amount: 555")).toBe(true);
      expect(v3Sent.has("Keep1 — Amount: 10")).toBe(true);
      expect(v3Sent.has("Keep2 — Amount: 20")).toBe(true);

      // Hand over v4 with a unit-labelled symbol banner "(£m)" on "Plan": per file-alone cross-sheet
      // unit framing (#3920), BOTH "Plan" AND "Sibling" re-check!
      await writeSourceFile(workDir, "Carry.xlsx", fiveRowBook(555, "(£m)").xlsx());
      const v4 = structured<Handed>(await handOver(agent, { path, folderId: env.coast.id }));
      expect(v4.status).toBe("checked");
      const v4Sent = new Set(
        checkCalls.splice(0).map((p) => p.match(/<sentence>\n([^\n]+)\n<\/sentence>/)?.[1] ?? ""),
      );
      expect(v4Sent.has("Row1 — Amount: 100")).toBe(true);
      expect(v4Sent.has("Keep1 — Amount: 10")).toBe(true);
      expect(v4Sent.has("Keep2 — Amount: 20")).toBe(true);
    } finally {
      await agent.close();
    }
  });

  // protects=formula cells on mixed typed+formula rows stay checkable items, row label comes from the first non-empty text cell to the left (skipping typed row numbers), and workbookCellHeadings returns cell, row and column (#3920); fails_when=mixed-row formulas are dropped, typed row numbers become row labels, or cell addresses are omitted
  test("mixed typed+formula rows emit all cells, row label uses leftmost text cell, and workbookCellHeadings reads cell, row and column (#3920)", async () => {
    const { core, sorted, sources } = await setUp();
    const formulas = new WorkbookBuilder();
    formulas.sheet("Calc").number("A1", 2).formula("B1", "A1*3", 6).formula("C1", "A1+1", 3);
    const formulasPath = await writeSourceFile(sources, "Calc.xlsx", formulas.xlsx());
    const calcResult = await core.verifyDocument({ path: formulasPath, sheet: "Calc" });
    if (!calcResult.ok) throw new Error(`Not verified: ${calcResult.reason}`);
    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: calcResult.mind.id })).kind,
    ).toBe("found");
    expect(sorted.splice(0).flat()).toEqual(["Calc", "2", "6", "3"]);

    const numbered = new WorkbookBuilder();
    numbered
      .sheet("Sources")
      .text("A1", "#")
      .text("B1", "Source")
      .text("C1", "Amount")
      .number("A2", 1)
      .text("B2", "Lease agreement")
      .number("C2", 14000);
    const numberedPath = await writeSourceFile(sources, "Sources.xlsx", numbered.xlsx());
    const numberedResult = await core.verifyDocument({ path: numberedPath, sheet: "Sources" });
    if (!numberedResult.ok) throw new Error(`Not verified: ${numberedResult.reason}`);
    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: numberedResult.mind.id }))
        .kind,
    ).toBe("found");
    expect(sorted.splice(0).flat()).toEqual([
      "Sources",
      "#: 1",
      "Source: Lease agreement",
      "Lease agreement — Amount: 14000",
    ]);

    const { client } = await tableOf(core, numberedResult.mind.id);
    const wbCells = workbookCellsOf(verificationOf(client.doc));
    const sentences = everySentence(client.doc.getXmlFragment("blocks"), { headings: true });
    const lease = sentences.find((each) => each.text === "Lease agreement");
    const amount = sentences.find((each) => each.text === "14000");
    const heading = sentences.find((each) => each.text === "Sources");
    if (!lease || !amount || !heading) throw new Error("Expected sentences missing.");
    expect(workbookCellHeadings(lease.element, wbCells)).toEqual({
      cell: "Sources!B2",
      column: "Source",
    });
    expect(workbookCellHeadings(amount.element, wbCells)).toEqual({
      cell: "Sources!C2",
      row: "Lease agreement",
      column: "Amount",
    });
    expect(workbookCellHeadings(heading.element, wbCells)).toEqual({});
  });

  // protects=pre-#3920 workbook Notes (without workbook.cells) keep main's row-anchored items unchanged even with identical-layout sheets, with zero migration (#3920 Blocker 5); fails_when=a legacy workbook switches to per-cell mode or drops standing row marks
  test("a pre-#3920 workbook without cells map keeps main row-anchored items unchanged (#3920)", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book
      .sheet("Budget")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("C1", "2027")
      .text("A2", "Rent")
      .number("B2", 14000)
      .number("C2", 14000);
    book
      .sheet("Actual")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("C1", "2027")
      .text("A2", "Rent")
      .number("B2", 14000)
      .number("C2", 14000);
    const multiPath = await writeSourceFile(sources, "LegacyIdentical.xlsx", book.xlsx());
    const verified = await core.verifyDocument({ path: multiPath, allSheets: true });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    const client = await connectToMind(core, verified.mind.id);
    await client.settled();
    const saved = verificationOf(client.doc);
    if (!saved?.workbook) throw new Error("Verification missing.");
    // Pre-#3920 workbooks did not store `workbook.cells`.
    const { cells: _, ...legacyWorkbook } = saved.workbook;
    client.doc.transact(() => {
      writeVerification(client.doc.getMap(MIND_SETTINGS_FIELD), {
        ...saved,
        workbook: legacyWorkbook,
      });
    });
    await client.settled();
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("Verification missing.");

    const blocks = client.doc.getXmlFragment("blocks");
    // Row-anchored claims only (headings + col-0 anchor per sheet), never per-cell items.
    expect(fileCheckLines(blocks, verification).map((each) => each.said)).toEqual([
      "Budget",
      "Rent — 2026: 14000; 2027: 14000",
      "Actual",
      "Rent — 2026: 14000; 2027: 14000",
    ]);

    const rentLabel = everySentence(blocks, { headings: true }).find(
      (each) => each.text === "Rent",
    );
    if (!rentLabel) throw new Error("Rent label cell missing.");
    const basis = standsOn(rentLabel, verification);
    expect(basis.claim).toBe("Rent — 2026: 14000; 2027: 14000");

    const legacyCheck: ClaimCheckAttributes = {
      id: "legacy-rent",
      request: "req-legacy",
      action: "check-against-documents",
      state: "supported",
      reason: null,
      detail: null,
      providerId: null,
      modelId: "outside-ai",
      text: "Rent",
      evidence: null,
      says: "Rent is 14,000.",
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-11-28T12:00:00.000Z",
      outside: true,
      judgedWith: { file: fingerprintOf(basis) },
    };
    client.doc.transact(() => {
      markSentence(rentLabel.element, rentLabel.from, rentLabel.to, legacyCheck);
    });
    await client.settled();

    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    expect(judgedNow(blocks, "").get("legacy-rent")).toEqual(legacyCheck.judgedWith);
    expect(
      claimCheckShown(legacyCheck, {
        footing: "not-yet-known",
        text: "Rent",
        versions,
        folderId: null,
        scope: null,
        judgedWith: () => judgedNow(blocks, "").get("legacy-rent") ?? null,
      }).state,
    ).toBe("supported");

    // Editing B2 ("14000" -> "15000") invalidates the legacy col-0 mark.
    client.doc.transact(() => {
      const b2 = everySentence(blocks, { headings: true }).find((each) => each.text === "14000");
      const textNode = b2?.element.toArray()[0];
      if (!(textNode instanceof Y.XmlText)) throw new Error("B2 text node missing.");
      textNode.delete(0, textNode.length);
      textNode.insert(0, "15000");
    });
    await client.settled();

    expect(judgedNow(blocks, "").get("legacy-rent")).not.toEqual(legacyCheck.judgedWith);
    expect(
      claimCheckShown(legacyCheck, {
        footing: "not-yet-known",
        text: "Rent",
        versions,
        folderId: null,
        scope: null,
        judgedWith: () => judgedNow(blocks, "").get("legacy-rent") ?? null,
      }),
    ).toEqual({ state: "needs-recheck", why: "context" });
  });

  // protects=a workbook cell containing multiple sentences produces distinct per-sentence claims rather than duplicating the whole cell text (#3920); fails_when=both sentences receive identical said strings
  test("a multi-sentence workbook cell produces distinct claims per sentence (#3920)", async () => {
    const { core, sorted, sources } = await setUp();
    const inline = (ref: string, words: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
    const book = xlsxPackage({
      sheets: [
        {
          name: "Terms",
          xml: [
            "<sheetData>",
            `<row r="1">${inline("A1", "Topic")}${inline("B1", "Summary")}</row>`,
            `<row r="2">${inline("A2", "Payment terms")}${inline("B2", "Clause 12 applies. Payment is due in 30 days.")}</row>`,
            "</sheetData>",
          ].join(""),
        },
      ],
    });
    const path = await writeSourceFile(sources, "MultiSentenceSort.xlsx", book);
    const verified = await core.verifyDocument({ path, sheet: "Terms" });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id })).kind,
    ).toBe("found");
    expect(sorted.flat()).toEqual([
      "Terms",
      "Topic: Payment terms",
      "Payment terms — Summary: Clause 12 applies.",
      "Payment terms — Summary: Payment is due in 30 days.",
    ]);
  });

  // protects=col-0 cells emit as items for the model to judge while covered merge cells do not emit, and cell addresses + leftmost text row labels distinguish sheets and headerless columns in standsOn (#3920); fails_when=col-0 text is excluded by code, covered merge cells emit, or Budget!B2/Actual!B2 and headerless columns collide
  test("col-0 cells emit with covered merge cells excluded, and cell addresses + indented labels distinguish standsOn (#3920)", async () => {
    const { core, sorted, sources } = await setUp();
    const inline = (ref: string, words: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
    const book = xlsxPackage({
      sheets: [
        {
          name: "Schedule",
          xml: [
            "<sheetData>",
            `<row r="1">${inline("A1", "Item")}${inline("B1", "Tag")}${inline("C1", "Q1")}${inline("D1", "Q2")}</row>`,
            `<row r="2">${inline("A2", "Supplier holds ISO 27001 certification")}${inline("B2", "Audit report p.4")}</row>`,
            `<row r="3">${inline("A3", "Total operating expenses (draft)")}<c r="C3"><v>100</v></c><c r="D3"><v>200</v></c></row>`,
            `<row r="4">${inline("B4", "Cost of sales")}<c r="C4"><v>110</v></c></row>`,
            "</sheetData>",
            '<mergeCells count="1"><mergeCell ref="A3:B3"/></mergeCells>',
          ].join(""),
        },
      ],
    });
    const path = await writeSourceFile(sources, "ColAAndIndented.xlsx", book);
    const verified = await core.verifyDocument({ path, sheet: "Schedule" });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);

    const { client } = await tableOf(core, verified.mind.id);
    const verification = verificationOf(client.doc);
    const workbookCells = workbookCellsOf(verification);
    if (!verification || !workbookCells) throw new Error("Workbook cells missing.");
    const sentences = everySentence(client.doc.getXmlFragment("blocks"), { headings: true });
    const find = (text: string) => {
      const found = sentences.find((each) => each.text === text);
      if (!found) throw new Error(`Sentence missing: ${text}`);
      return found;
    };

    expect(tableClaim(find("Supplier holds ISO 27001 certification"), workbookCells)).toMatchObject(
      {
        claim: "Item: Supplier holds ISO 27001 certification",
        cell: "Schedule!A2",
      },
    );
    expect(tableClaim(find("Audit report p.4"), workbookCells)).toMatchObject({
      claim: "Supplier holds ISO 27001 certification — Tag: Audit report p.4",
      cell: "Schedule!B2",
    });
    expect(tableClaim(find("110"), workbookCells)).toMatchObject({
      claim: "Cost of sales — Q1: 110",
      cell: "Schedule!C4",
    });

    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id })).kind,
    ).toBe("found");
    expect(sorted.flat()).toEqual([
      "Schedule",
      "Item: Supplier holds ISO 27001 certification",
      "Supplier holds ISO 27001 certification — Tag: Audit report p.4",
      "Item: Total operating expenses (draft)",
      "Total operating expenses (draft) — Q1: 100",
      "Total operating expenses (draft) — Q2: 200",
      "Tag: Cost of sales",
      "Cost of sales — Q1: 110",
    ]);

    // Multi-sheet identical rows and headerless sheets get distinct cell addresses and standsOn hashes.
    const twoSheets = new WorkbookBuilder();
    twoSheets
      .sheet("Budget")
      .text("A1", "Item")
      .text("B1", "Q1")
      .text("A2", "Revenue")
      .number("B2", 100);
    twoSheets
      .sheet("Actual")
      .text("A1", "Item")
      .text("B1", "Q1")
      .text("A2", "Revenue")
      .number("B2", 100);
    twoSheets.sheet("Headerless").text("A1", "Revenue").number("B1", 100).number("C1", 100);
    const multiPath = await writeSourceFile(sources, "MultiDistinct.xlsx", twoSheets.xlsx());
    const multi = await core.verifyDocument({ path: multiPath, allSheets: true });
    if (!multi.ok) throw new Error(`Not verified: ${multi.reason}`);
    const multiClient = await connectToMind(core, multi.mind.id);
    await multiClient.settled();
    const multiVer = verificationOf(multiClient.doc);
    const multiWb = workbookCellsOf(multiVer);
    if (!multiVer || !multiWb) throw new Error("Multi verification missing.");
    const hundreds = everySentence(multiClient.doc.getXmlFragment("blocks"), {
      headings: true,
    }).filter((each) => each.text === "100");
    expect(hundreds).toHaveLength(4);
    expect(hundreds.map((each) => workbookCellHeadings(each.element, multiWb).cell)).toEqual([
      "Budget!B2",
      "Actual!B2",
      "Headerless!B1",
      "Headerless!C1",
    ]);
    const bases = hundreds.map((each) => standsOn(each, multiVer));
    expect(bases.map((each) => each.claim)).toEqual([
      "Budget!B2: Revenue — Q1: 100",
      "Actual!B2: Revenue — Q1: 100",
      "Headerless!B1: Revenue — 100",
      "Headerless!C1: Revenue — 100",
    ]);
    expect(new Set(bases.map(fingerprintOf)).size).toBe(4);
  });

  // protects=liveSheetText and framingSheetText omit static data rows in framing mode and replace/omit multi-line header/cell rows without duplicating continuation lines (#3920 P1-3a/3b); fails_when=framing retains static import-time data rows or multi-line cells duplicate their second line
  test("liveSheetText and framingSheetText drop static data rows from framing and never duplicate multi-line continuation lines (#3920)", async () => {
    const { core, sources } = await setUp();
    const inline = (ref: string, words: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
    const book = xlsxPackage({
      sheets: [
        {
          name: "MultiLine",
          xml: [
            "<sheetData>",
            `<row r="1">${inline("A1", "Metric")}${inline("B1", "Revenue\n(£m)")}${inline("C1", "Notes")}</row>`,
            `<row r="2">${inline("A2", "All amounts in £m\nUnaudited")}</row>`,
            `<row r="3">${inline("A3", "Core\nrevenue")}<c r="B3"><v>110</v></c>${inline("C3", "Line 1\nLine 2")}</row>`,
            "</sheetData>",
          ].join(""),
        },
        {
          name: "Cover",
          xml: `<sheetData><row r="1">${inline("A1", "All figures in GBP millions unless noted.")}</row></sheetData>`,
        },
      ],
    });
    const path = await writeSourceFile(sources, "MultiLine.xlsx", book);
    const verified = await core.verifyDocument({ path, allSheets: true });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    const client = await connectToMind(core, verified.mind.id);
    await client.settled();
    const ver = verificationOf(client.doc);
    if (!ver) throw new Error("Verification missing.");
    const blocks = client.doc.getXmlFragment("blocks");

    const live = liveSheetText(blocks, ver);
    const liveSheet = live?.["1"] ?? "";
    const resolved = resolveWorkbookBasisFromBlocks(blocks, ver, new Set());
    const b3Sentence = everySentence(blocks, { headings: true }).find(
      (each) => each.text === "110",
    );
    if (!b3Sentence) throw new Error("B3 sentence missing.");
    const b3Context =
      resolved.items.get(
        workbookItemKey(b3Sentence.blockId, b3Sentence.occurrence, b3Sentence.text),
      )?.context ?? "";
    // Cover sheet (page 2, no table in blocks) is preserved in liveSheetText AND in per-cell basis context.
    expect(live?.["2"]).toContain("All figures in GBP millions unless noted.");
    expect(b3Context).toContain("All figures in GBP millions unless noted.");
    // Zero duplicated continuation lines for multi-line header, banner, or data cells.
    expect(liveSheet.match(/\(£m\)/g)).toHaveLength(1);
    expect(liveSheet.match(/Unaudited/g)).toHaveLength(1);
    expect(liveSheet.match(/Line 2/g)).toHaveLength(1);
    expect(b3Context.match(/\(£m\)/g)).toHaveLength(1);
    expect(b3Context.match(/Unaudited/g)).toHaveLength(1);
    // Framing omits static data row 3 (only its live non-numeric row neighbours appear, never "Row 3:").
    expect(b3Context).not.toContain("Row 3:");
  });

  test("carryChecks carries unchanged two-cell unit row skips v1->v2 and invalidates all figure marks when the two-cell unit row changes (#3920 Blocker 4)", async () => {
    const checkCalls: string[] = [];
    const plans: Record<string, Plan> = {
      "Revenue — Amount: 100": { verdict: "supported", quote: "Revenue is 100." },
      "Cost — Amount: 50": { verdict: "supported", quote: "Cost is 50 or 60." },
      "Cost — Amount: 60": { verdict: "supported", quote: "Cost is 50 or 60." },
    };
    const answer = checkGenerate(plans);
    const model = scriptedModel(
      (call: ModelCall) => {
        checkCalls.push(call.prompt);
        return checkReply(call, plans);
      },
      {
        generate: (call) => {
          if (call.question === "find-claims") {
            return {
              text: JSON.stringify(
                Object.fromEntries(
                  listedSentences(call.prompt).map(({ number, text }) => [
                    number,
                    text.includes("100") || text.includes("50") || text.includes("60")
                      ? "claim"
                      : "no",
                  ]),
                ),
              ),
            };
          }
          checkCalls.push(call.prompt);
          return answer(call);
        },
      },
    );
    const env = await started([], { model });
    const srcDir = await createTempDataFolder();
    const [source] = await addAndProcess(env.core, [
      await writeSourceFile(srcDir, "Accounts.txt", "Revenue is 100. Cost is 50 or 60."),
    ]);
    if (!source) throw new Error("Source not added.");
    await env.core.assignDocumentGroup(source.id, env.coast.id);
    const agent = await connectLegacyAgent(env.writer.launch);
    const makeVersion = (unit: string, cost: number) => {
      const book = new WorkbookBuilder();
      book
        .sheet("Plan")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", "Units")
        .text("B2", unit)
        .text("A3", "Revenue")
        .number("B3", 100)
        .text("A4", "Cost")
        .number("B4", cost);
      return book.xlsx();
    };
    const stampV1 = async (mindId: string) => {
      const client = await connectToMind(env.core, mindId);
      await client.settled();
      const ver = verificationOf(client.doc);
      if (!ver) throw new Error("v1 verification missing.");
      const blocks = client.doc.getXmlFragment("blocks");
      const initial = resolveWorkbookBasisFromBlocks(blocks, ver, new Set());
      const all = everySentence(blocks, { headings: true });
      const sOf = (text: string) => {
        const found = all.find((each) => each.text === text);
        if (!found) throw new Error(`Missing sentence: ${text}`);
        return found;
      };
      const a2Skip =
        initial.items.get(workbookItemKey(sOf("Units").blockId, 0, "Units"))?.skipKey ?? "";
      const b2Skip =
        initial.items.get(workbookItemKey(sOf("£ thousands").blockId, 0, "£ thousands"))?.skipKey ??
        "";
      const withUnitSkipped = resolveWorkbookBasisFromBlocks(
        blocks,
        ver,
        new Set([a2Skip, b2Skip]),
      );
      const makeMark = (id: string, text: string, file: string): ClaimCheckAttributes => ({
        id,
        request: "req-v1",
        action: "check-against-documents",
        state: "supported",
        reason: null,
        detail: null,
        providerId: null,
        modelId: "outside-ai",
        text,
        evidence: null,
        says: `${text} verified.`,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: env.coast.id, widened: false },
        versions: [{ documentId: source.id, contentHash: source.contentHash }],
        excluded: [],
        checkedAt: "2026-11-29T12:00:00.000Z",
        outside: true,
        judgedWith: { file },
      });
      const rev = sOf("100");
      const cost = sOf("50");
      const revHash =
        withUnitSkipped.items.get(workbookItemKey(rev.blockId, 0, "100"))?.basisHash ?? "";
      const costHash =
        withUnitSkipped.items.get(workbookItemKey(cost.blockId, 0, "50"))?.basisHash ?? "";
      client.doc.transact(() => {
        writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-29T12:00:00.000Z",
          sentences: 2,
          stop: null,
          skipped: [a2Skip, b2Skip],
          unexamined: [],
        });
        markSentence(rev.element, rev.from, rev.to, makeMark("m-rev", "100", revHash));
        markSentence(cost.element, cost.from, cost.to, makeMark("m-cost", "50", costHash));
      });
      await client.settled();
    };
    const sentSentences = (prompts: readonly string[]) =>
      new Set(prompts.map((p) => p.match(/<sentence>\n([^\n]+)\n<\/sentence>/)?.[1] ?? ""));
    try {
      // Scenario A: two-cell unit row changed ("£ thousands" -> "£ millions") -> skips drop & ALL figure marks re-check!
      const dirA = await createTempDataFolder();
      const pathA = await writeSourceFile(dirA, "UnitChange.xlsx", makeVersion("£ thousands", 50));
      const v1a = structured<Handed>(
        await handOver(agent, { path: pathA, folderId: env.coast.id }),
      );
      expect(v1a.status).toBe("checked");
      if (!v1a.mindId) throw new Error("v1a mindId missing.");
      await stampV1(v1a.mindId);

      checkCalls.splice(0);
      await writeSourceFile(dirA, "UnitChange.xlsx", makeVersion("£ millions", 50));
      const v2a = structured<Handed>(
        await handOver(agent, { path: pathA, folderId: env.coast.id }),
      );
      expect(v2a.status).toBe("checked");
      if (!v2a.mindId) throw new Error("v2a mindId missing.");
      const v2aClient = await connectToMind(env.core, v2a.mindId);
      await v2aClient.settled();
      const v2aSent = sentSentences(checkCalls);
      expect(v2aSent.has("Revenue — Amount: 100")).toBe(true);
      expect(v2aSent.has("Cost — Amount: 50")).toBe(true);

      // Scenario B: two-cell unit row unchanged, only Cost edited (50 -> 60) -> Row 2 skips carry,
      // Revenue (100) carries and stands immediately (NOT re-sent!), while Cost (60) checks fresh!
      const dirB = await createTempDataFolder();
      const pathB = await writeSourceFile(dirB, "UnitKept.xlsx", makeVersion("£ thousands", 50));
      const v1b = structured<Handed>(
        await handOver(agent, { path: pathB, folderId: env.coast.id }),
      );
      expect(v1b.status).toBe("checked");
      if (!v1b.mindId) throw new Error("v1b mindId missing.");
      await stampV1(v1b.mindId);

      checkCalls.splice(0);
      await writeSourceFile(dirB, "UnitKept.xlsx", makeVersion("£ thousands", 60));
      const v2b = structured<Handed>(
        await handOver(agent, { path: pathB, folderId: env.coast.id }),
      );
      expect(v2b.status).toBe("checked");
      if (!v2b.mindId) throw new Error("v2b mindId missing.");
      const v2bClient = await connectToMind(env.core, v2b.mindId);
      await v2bClient.settled();
      const v2bBlocks = v2bClient.doc.getXmlFragment("blocks");
      // Row 2 ("Units", "£ thousands") + row labels ("Revenue", "Cost") are recorded in mindCheck.skipped.
      expect(
        (readMindCheck(v2bClient.doc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? []).length,
      ).toBeGreaterThanOrEqual(2);
      const v2bSent = sentSentences(checkCalls);
      expect(v2bSent.has("Revenue — Amount: 100")).toBe(false);
      expect(v2bSent.has("Cost — Amount: 60")).toBe(true);
      const carriedMark = markedSentences(v2bBlocks).find((each) => each.check.text === "100");
      if (!carriedMark) throw new Error("Carried mark missing.");
      expect(carriedMark.check.modelId).toBe("outside-ai");
      expect(judgedNow(v2bBlocks, "").get(carriedMark.check.id)).toEqual(
        carriedMark.check.judgedWith,
      );
    } finally {
      await agent.close();
    }
  });

  test("editing a standalone unit banner invalidates cached claim sorting, in-app verifyClaims sends live sheet text, and sheetCounts caps sentence-level items (#3920)", async () => {
    const { core, sources, sorted, checkPrompts } = await setUp({
      "Revenue — Amount: 100": { verdict: "supported", quote: "Rent is 14,000 a year." },
    });
    // CodeRabbit Major #4: editing standalone unit banner ("All figures in £k" -> "All figures in $k")
    // invalidates findClaims sortedText so verifyClaims re-sorts instead of using stale cached claims.
    const bannerBook = new WorkbookBuilder();
    bannerBook
      .sheet("Plan")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "All figures in £k")
      .text("A3", "Revenue")
      .number("B3", 100);
    const bannerPath = await writeSourceFile(sources, "BannerSort.xlsx", bannerBook.xlsx());
    const verified = await core.verifyDocument({ path: bannerPath, sheet: "Plan" });
    if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
    expect(
      (await core.findClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id })).kind,
    ).toBe("found");
    const client = await connectToMind(core, verified.mind.id);
    await client.settled();
    const blocks = client.doc.getXmlFragment("blocks");
    client.doc.transact(() => {
      const banner = everySentence(blocks, { headings: true }).find(
        (each) => each.text === "All figures in £k",
      );
      const textNode = banner?.element.toArray()[0];
      if (!(textNode instanceof Y.XmlText)) throw new Error("Banner text node missing.");
      textNode.delete(0, textNode.length);
      textNode.insert(0, "All figures in $k");
    });
    await client.settled();

    // Should-fix 3 / CodeRabbit Major #2 & #4: verifyClaims detects the edited banner via sortingInput,
    // re-runs findClaims, and sends live edited sheet text ("$k") instead of stale import snapshot ("£k").
    const sortsBefore = sorted.length;
    checkPrompts.splice(0);
    expect(
      (await core.verifyClaims({ requestId: crypto.randomUUID(), mindId: verified.mind.id })).kind,
    ).toBe("checked");
    expect(sorted.length).toBeGreaterThan(sortsBefore);
    const revPrompt = checkPrompts.find((prompt) => prompt.includes("Revenue — Amount: 100"));
    expect(revPrompt).toContain("All figures in $k");
    expect(revPrompt).not.toContain("All figures in £k");
    await client.settled();
    const revMark = markedSentences(blocks).find((each) => each.check.text === "100");
    if (!revMark) throw new Error("Revenue mark missing.");
    expect(judgedNow(blocks, "").get(revMark.check.id)).toEqual(revMark.check.judgedWith);

    // Sentence-level item cap (700 rows × (1 label + 6 sentences) = 4,900 > MOST_WORKBOOK_ITEMS).
    const multiSent = new WorkbookBuilder();
    const msSheet = multiSent.sheet("Dense");
    msSheet.text("A1", "Topic").text("B1", "Summary");
    const sixSentences =
      "First fact stands. Second fact stands. Third fact stands. Fourth fact stands. Fifth fact stands. Sixth fact stands.";
    for (let r = 2; r <= 701; r++) {
      msSheet.text(`A${r}`, `Row ${r}`).text(`B${r}`, sixSentences);
    }
    const densePath = await writeSourceFile(sources, "DenseSentences.xlsx", multiSent.xlsx());
    expect(await core.verifyDocument({ path: densePath, sheet: "Dense" })).toEqual({
      ok: false,
      reason: "too-many",
      typed: 4_900,
      most: MOST_WORKBOOK_ITEMS,
      kind: "items",
    });
  });

  test("P1-1, P1-3, and #530: 2-row 1-col Cover sheet and supported/excluded two-cell unit rows invalidate in-app marks and block carryChecks (#3920)", async () => {
    const checkCalls: string[] = [];
    const plans: Record<string, Plan> = {
      "Units — Amount: £ thousands": { verdict: "supported", quote: "Amounts are in £ thousands." },
      "Revenue — Amount: 1200": { verdict: "supported", quote: "Revenue is 1200." },
      "Revenue — Amount: 100": { verdict: "supported", quote: "Revenue is 100." },
    };
    const answer = checkGenerate(plans);
    const model = scriptedModel(
      (call: ModelCall) => {
        checkCalls.push(call.prompt);
        return checkReply(call, plans);
      },
      {
        generate: (call) => {
          if (call.question === "find-claims") {
            // Exclude "Units" / "£ thousands" on P1-3 sheet when asked to test verification.claims framing;
            // keep "Revenue" numbers as claims.
            return {
              text: JSON.stringify(
                Object.fromEntries(
                  listedSentences(call.prompt).map(({ number, text }) => [
                    number,
                    text.includes("1200") ||
                    text.includes("100") ||
                    text.includes("£ thousands") ||
                    text.includes("£ millions")
                      ? "claim"
                      : "no",
                  ]),
                ),
              ),
            };
          }
          checkCalls.push(call.prompt);
          return answer(call);
        },
      },
    );
    const env = await started([], { model });
    const srcDir = await createTempDataFolder();
    const [source] = await addAndProcess(env.core, [
      await writeSourceFile(
        srcDir,
        "Ref.txt",
        "Amounts are in £ thousands. Revenue is 1200. Revenue is 100.",
      ),
    ]);
    if (!source) throw new Error("Source not added.");
    await env.core.assignDocumentGroup(source.id, env.coast.id);
    const agent = await connectLegacyAgent(env.writer.launch);
    const sentSentences = (prompts: readonly string[]) =>
      new Set(prompts.map((p) => p.match(/<sentence>\n([^\n]+)\n<\/sentence>/)?.[1] ?? ""));

    try {
      // P1-1: 2-row 1-col Cover sheet ("Overview" / "All figures in £ thousands") + P&L.
      // Editing Cover blocks carryChecks v1 -> v2 (P&L re-checks)!
      const makeCoverBook = (coverLine: string) => {
        const b = new WorkbookBuilder();
        b.sheet("Cover").text("A1", "Overview").text("A2", coverLine);
        b.sheet("PL")
          .text("A1", "Item")
          .text("B1", "Amount")
          .text("A2", "Revenue")
          .number("B2", 1200);
        return b.xlsx();
      };
      const coverDir = await createTempDataFolder();
      const coverPath = await writeSourceFile(
        coverDir,
        "CoverCarry.xlsx",
        makeCoverBook("All figures in £ thousands"),
      );
      const coverV1 = structured<Handed>(
        await handOver(agent, { path: coverPath, folderId: env.coast.id }),
      );
      expect(coverV1.status).toBe("checked");

      checkCalls.splice(0);
      await writeSourceFile(
        coverDir,
        "CoverCarry.xlsx",
        makeCoverBook("All figures in £ millions"),
      );
      const coverV2 = structured<Handed>(
        await handOver(agent, { path: coverPath, folderId: env.coast.id }),
      );
      expect(coverV2.status).toBe("checked");
      expect(sentSentences(checkCalls).has("Revenue — Amount: 1200")).toBe(true);

      // #530: Row 2 "Units | £ thousands" with B2 marked SUPPORTED (NOT skipped!) -> editing B2
      // in v2 blocks carryChecks so Row 3 Revenue (100) re-checks!
      const makeSupportedUnitBook = (unit: string) => {
        const b = new WorkbookBuilder();
        b.sheet("PL")
          .text("A1", "Item")
          .text("B1", "Amount")
          .text("A2", "Units")
          .text("B2", unit)
          .text("A3", "Revenue")
          .number("B3", 100);
        return b.xlsx();
      };
      const unitDir = await createTempDataFolder();
      const unitPath = await writeSourceFile(
        unitDir,
        "SupportedUnitCarry.xlsx",
        makeSupportedUnitBook("£ thousands"),
      );
      const unitV1 = structured<Handed>(
        await handOver(agent, { path: unitPath, folderId: env.coast.id }),
      );
      expect(unitV1.status).toBe("checked");
      if (!unitV1.mindId) throw new Error("unitV1 mindId missing.");
      // Confirm B2 ("£ thousands") was marked supported (not skipped) in v1!
      const unitV1Client = await connectToMind(env.core, unitV1.mindId);
      await unitV1Client.settled();
      const b2V1Mark = markedSentences(unitV1Client.doc.getXmlFragment("blocks")).find(
        (each) => each.check.text === "£ thousands",
      );
      expect(b2V1Mark?.check.state).toBe("supported");

      checkCalls.splice(0);
      await writeSourceFile(
        unitDir,
        "SupportedUnitCarry.xlsx",
        makeSupportedUnitBook("£ millions"),
      );
      const unitV2 = structured<Handed>(
        await handOver(agent, { path: unitPath, folderId: env.coast.id }),
      );
      expect(unitV2.status).toBe("checked");
      expect(sentSentences(checkCalls).has("Revenue — Amount: 100")).toBe(true);

      // File-alone scale row "Scale | 1000" (even when excluded by find-claims!) blocks carryChecks
      // and invalidates Revenue (100) on edit, while changing Cost (1200 -> 1300) carries Revenue.
      const makeExcludedScaleBook = (scaleVal: number, costVal: number) => {
        const b = new WorkbookBuilder();
        b.sheet("PL")
          .text("A1", "Item")
          .text("B1", "Amount")
          .text("A2", "Scale")
          .number("B2", scaleVal)
          .text("A3", "Revenue")
          .number("B3", 100)
          .text("A4", "Cost")
          .number("B4", costVal);
        return b.xlsx();
      };
      const exDir = await createTempDataFolder();
      const exPath = await writeSourceFile(
        exDir,
        "ExcludedNoteCarry.xlsx",
        makeExcludedScaleBook(1000, 1200),
      );
      const exV1 = structured<Handed>(
        await handOver(agent, { path: exPath, folderId: env.coast.id }),
      );
      expect(exV1.status).toBe("checked");
      if (!exV1.mindId) throw new Error("exV1 mindId missing.");
      const exV1Client = await connectToMind(env.core, exV1.mindId);
      await exV1Client.settled();
      const exV1Blocks = exV1Client.doc.getXmlFragment("blocks");
      const exV1RevMark = markedSentences(exV1Blocks).find((each) => each.check.text === "100");
      if (!exV1RevMark) throw new Error("exV1 Revenue mark missing.");
      expect(judgedNow(exV1Blocks, "").get(exV1RevMark.check.id)).toEqual(
        exV1RevMark.check.judgedWith,
      );

      // v2a: "Scale | 1000" unchanged, only Cost changed (1200 -> 1300) -> Revenue (100) CARRIES!
      checkCalls.splice(0);
      await writeSourceFile(exDir, "ExcludedNoteCarry.xlsx", makeExcludedScaleBook(1000, 1300));
      const exV2a = structured<Handed>(
        await handOver(agent, { path: exPath, folderId: env.coast.id }),
      );
      expect(exV2a.status).toBe("checked");
      expect(sentSentences(checkCalls).has("Revenue — Amount: 100")).toBe(false);

      // v2b: "Scale | 1000" -> "Scale | 1000000" changed -> Revenue (100) RE-CHECKS!
      checkCalls.splice(0);
      await writeSourceFile(exDir, "ExcludedNoteCarry.xlsx", makeExcludedScaleBook(1000000, 1300));
      const exV2b = structured<Handed>(
        await handOver(agent, { path: exPath, folderId: env.coast.id }),
      );
      expect(exV2b.status).toBe("checked");
      expect(sentSentences(checkCalls).has("Revenue — Amount: 100")).toBe(true);

      // Editing "1000" -> "1000000" in-Note on v1 immediately invalidates v1's Revenue (100) mark!
      exV1Client.doc.transact(() => {
        const b2 = everySentence(exV1Blocks, { headings: true }).find(
          (each) => each.text === "1000",
        );
        const textNode = b2?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("B2 text missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "1000000");
      });
      await exV1Client.settled();
      expect(judgedNow(exV1Blocks, "").get(exV1RevMark.check.id)).not.toEqual(
        exV1RevMark.check.judgedWith,
      );
    } finally {
      await agent.close();
    }
  });

  test("r5 P0-1 & P1-1: after in-app verifyClaims, editing/accepting a claimed cell keeps lower rows and P&L standing, and newly typed or edited-excluded cells surface in noteHealth and checkRecord (#3920)", async () => {
    const plans: Record<string, Plan> = {
      "Revenue — 2025: 1200": { verdict: "supported", quote: "Revenue is 1200." },
      "Costs — 2025: 310": { verdict: "supported", quote: "Costs are 310." },
      "Security — Status: SOC2 passed": { verdict: "supported", quote: "Security SOC2 passed." },
    };
    const answer = checkGenerate(plans);
    const model = scriptedModel((call: ModelCall) => checkReply(call, plans), {
      generate: (call) => {
        if (call.question === "find-claims") {
          return {
            text: JSON.stringify(
              Object.fromEntries(
                listedSentences(call.prompt).map(({ number, text }) => [
                  number,
                  text.includes("1200") || text.includes("310") || text.includes("SOC2 passed")
                    ? "claim"
                    : "no",
                ]),
              ),
            ),
          };
        }
        return answer(call);
      },
    });
    const env = await started([], { model });
    const srcDir = await createTempDataFolder();
    const [source] = await addAndProcess(env.core, [
      await writeSourceFile(
        srcDir,
        "Audit.txt",
        "Revenue is 1200. Costs are 310. Security SOC2 passed.",
      ),
    ]);
    if (!source) throw new Error("Source not added.");
    await env.core.assignDocumentGroup(source.id, env.coast.id);

    // Workbook with 1-data-row 3-col Findings sheet + numeric P&L sheet (with an empty cell C3 and excluded row "Prepared by | Finance team").
    const book = new WorkbookBuilder();
    book
      .sheet("Findings")
      .text("A1", "Area")
      .text("B1", "Status")
      .text("C1", "Owner")
      .text("A2", "Security")
      .text("B2", "SOC2 passed")
      .text("C2", "Infosec");
    book
      .sheet("PL")
      .text("A1", "Metric")
      .text("B1", "2025")
      .text("C1", "Extra")
      .text("A2", "Revenue")
      .number("B2", 1200)
      .text("A3", "Costs")
      .number("B3", 310)
      .text("A4", "Prepared by")
      .text("B4", "Finance team");
    const workDir = await createTempDataFolder();
    const path = await writeSourceFile(workDir, "InAppPostEdit.xlsx", book.xlsx());
    const ver = await env.core.verifyDocument({ path, folderId: env.coast.id, allSheets: true });
    if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);

    expect(
      (await env.core.findClaims({ requestId: crypto.randomUUID(), mindId: ver.mind.id })).kind,
    ).toBe("found");
    expect(
      (await env.core.verifyClaims({ requestId: crypto.randomUUID(), mindId: ver.mind.id })).kind,
    ).toBe("checked");

    const client = await connectToMind(env.core, ver.mind.id);
    await client.settled();
    const blocks = client.doc.getXmlFragment("blocks");
    const docs = await env.core.listDocuments();
    const versions = new Map(docs.map((d) => [d.id, d.contentHash]));
    const readHealthAndRecord = () => {
      const verification = verificationOf(client.doc);
      const { lines } = { lines: Object.fromEntries(judgedNow(blocks, "")) };
      const shownClaims = claimsOf(readMind(client), {
        footing: "not-yet-known",
        versions,
        folderId: env.coast.id,
        scope: null,
        judgedNow: new Map(Object.entries(lines)),
      }).claims;
      const health = noteHealth(readMind(client), {
        claims: shownClaims,
        skipped: new Set(readMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      const record = readRecord({
        fragment: blocks,
        language: "en",
        documents: docs,
        kept: [],
        folderId: env.coast.id,
        title: "",
        t: (key, params) => translate("en", key, params),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
      });
      return { shownClaims, health, record };
    };

    // Immediately after verifyClaims: 0 unchecked in both noteHealth and checkRecord; all 3 marks stand.
    const initial = readHealthAndRecord();
    expect(initial.health.toCheck).toEqual([]);
    expect(initial.record.notChecked).toBe(0);
    expect(initial.shownClaims.map((c) => [c.sentence.text, c.shown.state])).toEqual([
      ["SOC2 passed", "supported"],
      ["1200", "supported"],
      ["310", "supported"],
    ]);

    // P0-1a: Edit claimed numeric Revenue B2 (1200 -> 1250, keeping mark as Accept does):
    // Costs | 310 MUST stay standing (NOT pushed into framing -> needs-recheck)!
    const editCell = (oldText: string, newText: string) => {
      client.doc.transact(() => {
        const target = everySentence(blocks, { headings: true }).find((e) => e.text === oldText);
        const textNode = target?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error(`Missing "${oldText}"`);
        const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
        textNode.delete(0, textNode.length);
        textNode.insert(0, newText, delta[0]?.attributes);
      });
    };
    editCell("1200", "1250");
    await client.settled();

    const afterNumericEdit = readHealthAndRecord();
    const costsAfterNumeric = afterNumericEdit.shownClaims.find((c) => c.sentence.text === "310");
    expect(costsAfterNumeric?.shown.state).toBe("supported");

    // P0-1b: Under the unified framing rule (#3920), editing a non-figure Findings row invalidates P&L!
    editCell("SOC2 passed", "SOC2 pending");
    await client.settled();
    const afterFindingsEdit = readHealthAndRecord();
    const costsAfterFindings = afterFindingsEdit.shownClaims.find((c) => c.sentence.text === "310");
    expect(costsAfterFindings?.shown.state).toBe("needs-recheck");

    // Restore B2 & Findings!B2 so we test P1-1 cleanly from 0 unchecked.
    editCell("1250", "1200");
    editCell("SOC2 pending", "SOC2 passed");
    await client.settled();
    expect(readHealthAndRecord().health.toCheck).toEqual([]);

    // P1-1a: Edit excluded cell PL!B4 ("Finance team" -> "Revenue was £500m") -> surfaces in BOTH noteHealth & checkRecord!
    client.doc.transact(() => {
      const target = everySentence(blocks, { headings: true }).find(
        (e) => e.text === "Finance team",
      );
      const textNode = target?.element.toArray()[0];
      if (!(textNode instanceof Y.XmlText)) throw new Error("PL!B4 missing.");
      textNode.delete(0, textNode.length);
      textNode.insert(0, "Revenue was £500m");
    });
    await client.settled();
    const afterExcludedEdit = readHealthAndRecord();
    expect(afterExcludedEdit.health.toCheck.length).toBeGreaterThan(0);
    expect(afterExcludedEdit.record.notChecked).toBeGreaterThan(0);

    // P1-1b: Restore PL!B4, then type a brand-new figure ("999") into previously empty cell PL!C3 -> surfaces in BOTH!
    client.doc.transact(() => {
      const target = everySentence(blocks, { headings: true }).find(
        (e) => e.text === "Revenue was £500m",
      );
      const textNode = target?.element.toArray()[0];
      if (!(textNode instanceof Y.XmlText)) throw new Error("PL!B4 missing.");
      textNode.delete(0, textNode.length);
      textNode.insert(0, "Finance team");
    });
    await client.settled();
    expect(readHealthAndRecord().health.toCheck).toEqual([]);

    const cellsMap = verificationOf(client.doc)?.workbook?.cells ?? {};
    const c3Id = Object.entries(cellsMap).find(([, ref]) => ref === "PL!C3")?.[0];
    if (!c3Id) throw new Error("PL!C3 blockId missing.");
    client.doc.transact(() => {
      for (const node of blocks.createTreeWalker(() => true)) {
        if (node instanceof Y.XmlElement && node.getAttribute(BLOCK_ID_ATTRIBUTE) === c3Id) {
          node.insert(0, [new Y.XmlText("999")]);
          break;
        }
      }
    });
    await client.settled();
    const afterNewCell = readHealthAndRecord();
    expect(afterNewCell.health.toCheck.length).toBeGreaterThan(0);
    expect(afterNewCell.record.notChecked).toBeGreaterThan(0);
  });

  test("CodeRabbit 4733371876 & 4733371883: liveSheetText and verifyClaims include TipTap-inserted rows and drop deleted imported unit rows (#3920)", async () => {
    const plans: Record<string, Plan> = {
      "Revenue — Amount: 120": { verdict: "supported", quote: "Revenue is 120." },
    };
    const { core, sources, checkPrompts } = await setUp(plans, {
      sort: (prompt) =>
        JSON.stringify(
          Object.fromEntries(
            listedSentences(prompt).map(({ number, text }) => [
              number,
              text.includes("120") ? "claim" : "no",
            ]),
          ),
        ),
    });
    await addAndProcess(core, [
      await writeSourceFile(sources, "LiveRef.md", "# Ref\n\nRevenue is 120 in £ thousands.\n"),
    ]);
    const book = new WorkbookBuilder();
    book
      .sheet("PL")
      .text("A1", "Item")
      .text("B1", "Amount")
      .text("A2", "Units")
      .text("B2", "£ thousands")
      .text("A3", "Revenue")
      .number("B3", 120);
    const path = await writeSourceFile(sources, "LiveRows.xlsx", book.xlsx());
    const ver = await core.verifyDocument({ path, sheet: "PL" });
    if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
    await core.findClaims({ requestId: "find-live", mindId: ver.mind.id });
    await core.verifyClaims({ requestId: "check-live", mindId: ver.mind.id });

    const client = await connectToMind(core, ver.mind.id);
    await client.settled();
    const blocks = client.doc.getXmlFragment("blocks");
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("Verification missing.");
    const revMark = markedSentences(blocks).find((m) => m.check.text === "120");
    if (!revMark) throw new Error("Revenue mark missing.");
    expect(judgedNow(blocks, "").get(revMark.check.id)).toEqual(revMark.check.judgedWith);

    // 4733371883: Delete imported Row 2 ("Units | £ thousands") from the Yjs table ->
    // liveSheetText drops Row 2, judgedNow invalidates Revenue ("120"), and verifyClaims no longer sends it.
    client.doc.transact(() => {
      const table = blocks
        .toArray()
        .find(
          (node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "table",
        );
      if (!table) throw new Error("Table missing.");
      table.delete(1, 1);
    });
    await client.settled();

    const afterDeleteSheets = liveSheetText(blocks, verification);
    expect(afterDeleteSheets?.["1"]).not.toContain("£ thousands");
    expect(judgedNow(blocks, "").get(revMark.check.id)).not.toEqual(revMark.check.judgedWith);

    // 4733371876: Insert a brand-new TipTap row ("Units | £ millions", excelRow: null) into the table ->
    // liveSheetText includes "Units | £ millions", and verifyClaims sends it to the model!
    client.doc.transact(() => {
      const table = blocks
        .toArray()
        .find(
          (node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "table",
        );
      if (!table) throw new Error("Table missing.");
      const makeCell = (id: string, text: string) => {
        const cell = new Y.XmlElement("tableCell");
        const para = new Y.XmlElement("paragraph");
        para.setAttribute(BLOCK_ID_ATTRIBUTE, id);
        para.insert(0, [new Y.XmlText(text)]);
        cell.insert(0, [para]);
        return cell;
      };
      const insertedRow = new Y.XmlElement("tableRow");
      insertedRow.insert(0, [makeCell("ins-u-a", "Units"), makeCell("ins-u-b", "£ millions")]);
      table.insert(1, [insertedRow]);
    });
    await client.settled();

    const afterInsertSheets = liveSheetText(blocks, verification);
    expect(afterInsertSheets?.["1"]).toContain("Units | £ millions");
    checkPrompts.length = 0;
    await core.verifyClaims({ requestId: "check-live-inserted", mindId: ver.mind.id });
    expect(checkPrompts.some((p) => p.includes("Units | £ millions"))).toBe(true);
    expect(checkPrompts.some((p) => p.includes("£ thousands"))).toBe(false);
  });

  test("Blocker 1 carryChecks: unit row below figures, 2-col Cover with typed year, and numbered Notes block carryChecks on edit (#3920)", async () => {
    const checkCalls: string[] = [];
    const plans: Record<string, Plan> = {
      "Revenue — Amount: 120": { verdict: "supported", quote: "Revenue is 120." },
      "Costs — Amount: 80": { verdict: "supported", quote: "Costs are 80." },
    };
    const answer = checkGenerate(plans);
    const model = scriptedModel(
      (call: ModelCall) => {
        checkCalls.push(call.prompt);
        return checkReply(call, plans);
      },
      {
        generate: (call) => {
          if (call.question === "find-claims") {
            return {
              text: JSON.stringify(
                Object.fromEntries(
                  listedSentences(call.prompt).map(({ number, text }) => [
                    number,
                    /\b(?:120|80)\b/.test(text) ? "claim" : "no",
                  ]),
                ),
              ),
            };
          }
          checkCalls.push(call.prompt);
          return answer(call);
        },
      },
    );
    const env = await started([], { model });
    const srcDir = await createTempDataFolder();
    const [source] = await addAndProcess(env.core, [
      await writeSourceFile(srcDir, "CarryB1Ref.txt", "Revenue is 120. Costs are 80."),
    ]);
    if (!source) throw new Error("Source not added.");
    await env.core.assignDocumentGroup(source.id, env.coast.id);
    const agent = await connectLegacyAgent(env.writer.launch);

    const makeBook = (opts: {
      belowUnit: string;
      coverCurrency: string;
      noteUnit: string;
      otherVal?: number;
    }) => {
      const book = new WorkbookBuilder();
      book
        .sheet("Cover")
        .text("A1", "Company")
        .text("B1", "Acme Ltd")
        .text("A2", "Year end")
        .number("B2", 2025)
        .text("A3", "Currency")
        .text("B3", opts.coverCurrency);
      book.sheet("Notes").number("A1", 1).text("B1", opts.noteUnit);
      book
        .sheet("PL")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", "Revenue")
        .number("B2", 120)
        .text("A3", "Costs")
        .number("B3", 80)
        .text("A4", "Other")
        .number("B4", opts.otherVal ?? 50)
        .text("A5", "Units")
        .text("B5", opts.belowUnit);
      return book.xlsx();
    };

    const bookDir = await createTempDataFolder();
    const bookPath = await writeSourceFile(
      bookDir,
      "CarryB1.xlsx",
      makeBook({
        belowUnit: "£ thousands",
        coverCurrency: "GBP thousands",
        noteUnit: "Figures in £ thousands",
      }),
    );

    const runCarry = async (opts: {
      belowUnit: string;
      coverCurrency: string;
      noteUnit: string;
      otherVal?: number;
    }) => {
      await writeSourceFile(bookDir, "CarryB1.xlsx", makeBook(opts));
      const handed = structured<Handed>(
        await handOver(agent, { path: bookPath, folderId: env.coast.id }),
      );
      expect(handed.status).toBe("checked");
      if (!handed.mindId) throw new Error("Handed mindId missing.");
      const client = await connectToMind(env.core, handed.mindId);
      await client.settled();
      return verificationOf(client.doc)?.kept ?? 0;
    };

    try {
      // v1 baseline
      await runCarry({
        belowUnit: "£ thousands",
        coverCurrency: "GBP thousands",
        noteUnit: "Figures in £ thousands",
        otherVal: 50,
      });
      // v2 changes unrelated data row Other (50 -> 55) -> carries both Revenue (120) and Costs (80)!
      expect(
        await runCarry({
          belowUnit: "£ thousands",
          coverCurrency: "GBP thousands",
          noteUnit: "Figures in £ thousands",
          otherVal: 55,
        }),
      ).toBe(2);
      // v3 edits unit row BELOW figures -> carries 0!
      expect(
        await runCarry({
          belowUnit: "£ millions",
          coverCurrency: "GBP thousands",
          noteUnit: "Figures in £ thousands",
        }),
      ).toBe(0);
      // v4 edits 2-col Cover currency (with typed Year end 2025) -> carries 0!
      expect(
        await runCarry({
          belowUnit: "£ millions",
          coverCurrency: "GBP millions",
          noteUnit: "Figures in £ thousands",
        }),
      ).toBe(0);
      // v5 edits numbered Notes row (typed 1 in col 0) -> carries 0!
      expect(
        await runCarry({
          belowUnit: "£ millions",
          coverCurrency: "GBP millions",
          noteUnit: "Figures in £ millions",
        }),
      ).toBe(0);
    } finally {
      await agent.close();
      await env.core.close();
    }
  });

  // protects=a unit line past the 8,000-char preview cut reaches liveSheetText and verifyClaims, stays in lockstep with resolveWorkbookBasisFromBlocks, and disappears if deleted from the imported table (#3974); fails_when=past-cut unit line is missing from liveSheetText or checkPrompts, or deleted imported unit row still leaks
  test("unit line past the 8,000-char sheet preview cut is sent to verifyClaims and dropped when deleted (#3974)", async () => {
    const plans: Record<string, Plan> = {
      "Revenue line 001 — Amount: 120": { verdict: "supported", quote: "Revenue line 001 is 120." },
    };
    const { core, sources, checkPrompts } = await setUp(plans, {
      sort: (prompt) =>
        JSON.stringify(
          Object.fromEntries(
            listedSentences(prompt).map(({ number, text }) => [
              number,
              text.includes("Revenue line 001") && text.includes("120") ? "claim" : "no",
            ]),
          ),
        ),
    });
    await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "LongSheetRef.md",
        "# Ref\n\nRevenue line 001 is 120 in £ thousands.\n",
      ),
    ]);

    const book = new WorkbookBuilder();
    const sheet = book.sheet("PL").text("A1", "Item").text("B1", "Amount");
    sheet.text("A2", "Revenue line 001").number("B2", 120);
    // Pad enough data rows so stored preview hits the 8,000-char cut well before the bottom unit line.
    for (let r = 3; r <= 160; r++) {
      sheet
        .text(`A${r}`, `Expense line ${String(r).padStart(3, "0")} ${"x".repeat(45)}`)
        .number(`B${r}`, r);
    }
    sheet.text("A161", "Units").text("B161", "£ thousands");

    const path = await writeSourceFile(sources, "LongUnitBottom.xlsx", book.xlsx());
    const ver = await core.verifyDocument({ path, sheet: "PL" });
    if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);

    const client = await connectToMind(core, ver.mind.id);
    await client.settled();
    const blocks = client.doc.getXmlFragment("blocks");
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("Verification missing.");

    // Stored preview itself is capped at 8,000 chars and omits Row 161.
    expect(verification.sheets?.["1"]).toContain("more rows omitted");
    expect(verification.sheets?.["1"]).not.toContain("Row 161:");

    // liveSheetText includes Row 161 under "Rows the figures are read by:" while keeping preview bounded.
    const live = liveSheetText(blocks, verification);
    expect(live?.["1"]).toContain("more rows omitted");
    expect(live?.["1"]).toContain("Rows the figures are read by:");
    expect(live?.["1"]).toContain("Row 161: Units | £ thousands");
    expect(live?.["1"]).not.toContain("Row 160:");

    // Mark standing basis includes Row 161 too.
    const basis = resolveWorkbookBasisFromBlocks(blocks, verification, new Set());
    const b2Sentence = everySentence(blocks, { headings: true }).find(
      (each) => each.text === "120",
    );
    if (!b2Sentence) throw new Error("B2 sentence missing.");
    const b2Context =
      basis.items.get(workbookItemKey(b2Sentence.blockId, b2Sentence.occurrence, b2Sentence.text))
        ?.context ?? "";
    expect(b2Context).toContain("Row 161: Units | £ thousands");

    // In-app verifyClaims actually sends the past-cut unit line to the model!
    await core.findClaims({ requestId: "find-long", mindId: ver.mind.id });
    checkPrompts.length = 0;
    await core.verifyClaims({ requestId: "check-long", mindId: ver.mind.id });
    expect(checkPrompts.some((prompt) => prompt.includes("Row 161: Units | £ thousands"))).toBe(
      true,
    );

    // Deleting the imported unit row (Row 161) removes it from both liveSheetText and mark standing.
    client.doc.transact(() => {
      const table = blocks
        .toArray()
        .find(
          (node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "table",
        );
      if (!table) throw new Error("Table missing.");
      table.delete(table.length - 1, 1);
    });
    await client.settled();

    const afterDelete = liveSheetText(blocks, verification);
    expect(afterDelete?.["1"]).not.toContain("£ thousands");
    const afterBasis = resolveWorkbookBasisFromBlocks(blocks, verification, new Set());
    const afterContext =
      afterBasis.items.get(
        workbookItemKey(b2Sentence.blockId, b2Sentence.occurrence, b2Sentence.text),
      )?.context ?? "";
    expect(afterContext).not.toContain("£ thousands");
  });

  // protects=cross-sheet framing row past the 8,000-char preview cut on Notes reaches both resolveWorkbookBasisFromBlocks AND in-app findClaims/verifyClaims for Summary!B2 (#3974); fails_when=in-app sheetSaidOf or findClaimsPrompt drops cross-sheet framing rows that mark standing includes
  test("cross-sheet framing row past the preview cut on Notes reaches in-app findClaims and verifyClaims for Summary (#3974)", async () => {
    const sortPrompts: string[] = [];
    const plans: Record<string, Plan> = {
      "Revenue — Amount: 120": { verdict: "supported", quote: "Revenue is 120." },
    };
    const { core, sources, checkPrompts } = await setUp(plans, {
      sort: (prompt) => {
        sortPrompts.push(prompt);
        return JSON.stringify(
          Object.fromEntries(
            listedSentences(prompt).map(({ number, text }) => [
              number,
              text.includes("Revenue") && text.includes("120") ? "claim" : "no",
            ]),
          ),
        );
      },
    });
    await addAndProcess(core, [
      await writeSourceFile(sources, "CrossRef.md", "# Ref\n\nRevenue is 120 in £ thousands.\n"),
    ]);

    const book = new WorkbookBuilder();
    const notes = book.sheet("Notes").text("A1", "Note").text("B1", "Detail");
    for (let r = 2; r <= 155; r++) {
      notes.text(`A${r}`, `Item ${r}`).text(`B${r}`, `General note ${r} ${"n".repeat(45)}`);
    }
    notes.text("A156", "Units").text("B156", "£ thousands");
    book
      .sheet("Summary")
      .text("A1", "Metric")
      .text("B1", "Amount")
      .text("A2", "Revenue")
      .number("B2", 120);

    const path = await writeSourceFile(sources, "CrossSheetPastCut.xlsx", book.xlsx());
    const ver = await core.verifyDocument({ path, allSheets: true });
    if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);

    const client = await connectToMind(core, ver.mind.id);
    await client.settled();
    const blocks = client.doc.getXmlFragment("blocks");
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("Verification missing.");

    // Mark standing for Summary!B2 includes Notes Row 156.
    const basis = resolveWorkbookBasisFromBlocks(blocks, verification, new Set());
    const revSentence = everySentence(blocks, { headings: true }).find(
      (each) => each.text === "120",
    );
    if (!revSentence) throw new Error("Summary!B2 sentence missing.");
    const revContext =
      basis.items.get(
        workbookItemKey(revSentence.blockId, revSentence.occurrence, revSentence.text),
      )?.context ?? "";
    expect(revContext).toContain("Row 156: Units | £ thousands");

    // In-app findClaims includes Notes Row 156 in the batch containing Summary!B2.
    await core.findClaims({ requestId: "find-cross", mindId: ver.mind.id });
    expect(
      sortPrompts.some(
        (prompt) => prompt.includes("120") && prompt.includes("Row 156: Units | £ thousands"),
      ),
    ).toBe(true);

    // In-app verifyClaims sends Notes Row 156 alongside Summary!B2.
    checkPrompts.length = 0;
    await core.verifyClaims({ requestId: "check-cross", mindId: ver.mind.id });
    expect(checkPrompts.some((prompt) => prompt.includes("Row 156: Units | £ thousands"))).toBe(
      true,
    );
  });

  test("real .xlsx preamble rows above a multi-column header become Class 1 framing in both mark standing and liveSheetText (#3974)", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book
      .sheet("PL")
      .text("A1", "Figures ×")
      .number("B1", 1000)
      .text("A2", "Rounded to")
      .number("B2", 1000)
      .text("A3", "Line item")
      .text("B3", "FY24")
      .text("A4", "Revenue")
      .number("B4", 120);

    const path = await writeSourceFile(sources, "PreambleUnits.xlsx", book.xlsx());
    const ver = await core.verifyDocument({ path, sheet: "PL" });
    if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);

    const client = await connectToMind(core, ver.mind.id);
    await client.settled();
    const blocks = client.doc.getXmlFragment("blocks");
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("Verification missing.");

    const basis = resolveWorkbookBasisFromBlocks(blocks, verification, new Set());
    const live = liveSheetText(blocks, verification);
    const revSentence = everySentence(blocks, { headings: true }).find(
      (each) => each.text === "120",
    );
    if (!revSentence) throw new Error("PL!B4 sentence missing.");
    const revContext =
      basis.items.get(
        workbookItemKey(revSentence.blockId, revSentence.occurrence, revSentence.text),
      )?.context ?? "";

    expect(revContext).toContain("Row 1: Figures × | 1000");
    expect(revContext).toContain("Row 2: Rounded to | 1000");
    expect(revContext).toContain("Row 3: Line item | FY24");
    expect(live?.["1"]).toContain("Row 1: Figures × | 1000");
    expect(live?.["1"]).toContain("Row 2: Rounded to | 1000");
    expect(live?.["1"]).toContain("Row 3: Line item | FY24");

    // Headerless sheet with a mid-sheet text row ("Status | Preliminary") must NOT promote that
    // row to column header above "Revenue | 120" / "Costs | 80" (CodeRabbit #4736158775).
    const headerless = new WorkbookBuilder();
    headerless
      .sheet("Raw")
      .text("A1", "Revenue")
      .number("B1", 120)
      .text("A2", "Status")
      .text("B2", "Preliminary")
      .text("A3", "Costs")
      .number("B3", 80);
    const rawPath = await writeSourceFile(sources, "HeaderlessMidText.xlsx", headerless.xlsx());
    const rawVer = await core.verifyDocument({ path: rawPath, sheet: "Raw" });
    if (!rawVer.ok) throw new Error(`Not verified: ${rawVer.reason}`);
    const rawClient = await connectToMind(core, rawVer.mind.id);
    await rawClient.settled();
    const rawBlocks = rawClient.doc.getXmlFragment("blocks");
    const rawVerification = verificationOf(rawClient.doc);
    if (!rawVerification) throw new Error("Raw verification missing.");
    const rawBasis = resolveWorkbookBasisFromBlocks(rawBlocks, rawVerification, new Set());
    const rawRev = everySentence(rawBlocks, { headings: true }).find((each) => each.text === "120");
    if (!rawRev) throw new Error("Raw!B1 sentence missing.");
    const rawItem = rawBasis.items.get(
      workbookItemKey(rawRev.blockId, rawRev.occurrence, rawRev.text),
    );
    expect(rawItem?.claim).not.toContain("Preliminary");
  });
});
