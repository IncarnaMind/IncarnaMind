/**
 * Check a workbook someone else built (#3278): every sheet (#3412) becomes the check's tables, each
 * typed-in number a claim on what it shows, each formula worked out again and the saved results that
 * differ kept with the check (#4170).
 * Which cell is typed in and which a formula comes from the file's structure.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import { FIND_WORKBOOK_CLAIMS_INSTRUCTIONS } from "../../src/core/answers/checks/claims";
import { everySentence, markedSentences } from "../../src/core/answers/checks/sentences";
import {
  judgedNow,
  liveSheetText,
  resolveWorkbookBasisFromBlocks,
  standsOn,
  workbookCellsOf,
} from "../../src/core/answers/checks/standing";
import { fingerprintOf } from "../../src/core/answers/checks/standingDigest";
import { tableClaim, workbookCellHeadings } from "../../src/core/answers/checks/verifyTables";
import { verificationOf } from "../../src/shared/verification";
import { workbookItemKey } from "../../src/shared/workbookTable";
import { connectLegacyAgent } from "../helpers/agents";
import {
  checkGenerate,
  checkReply,
  isCheckRun,
  listedSentences,
  type Plan,
  sentenceOf,
} from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { appResult, checkFile, type FileCheckClient } from "../helpers/fileChecks";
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

/**
 * Adds the workbook to the Library and presses Check on it, as the file's tab does: every sheet, its
 * claims found and checked at once.
 */
async function checkBook(core: Core, path: string) {
  const [book] = await addAndProcess(core, [path]);
  if (!book) throw new Error(`${path} wasn't added.`);
  const { start, client } = await checkFile(core, book.id);
  const result = appResult(start);
  if (!client || !result) throw new Error(`Not checked: ${JSON.stringify(start)}`);
  await client.settled();
  return { documentId: book.id, targetId: client.targetId, result, client };
}

/** Why a press on the workbook made no check. */
async function refusedBook(core: Core, path: string) {
  const [book] = await addAndProcess(core, [path]);
  if (!book) throw new Error(`${path} wasn't added.`);
  const { start } = await checkFile(core, book.id);
  if (start.kind !== "refused") throw new Error(`Checked: ${JSON.stringify(start)}`);
  return start.made;
}

function tableOf(book: { client: FileCheckClient }) {
  const blocks: JSONContent[] = readMind(book.client).toJSON().content ?? [];
  return { client: book.client, blocks };
}

describe("Check a workbook", () => {
  test("a sheet becomes a Note of one table; its formulas are worked out again and the one that differs is kept", async () => {
    const { core, path } = await setUp();

    const result = await checkBook(core, path);
    const { client, blocks } = tableOf(result);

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
      sheet: "",
      range: null,
      checked: 2,
      unchecked: 0,
      differs: [{ cell: "Plan!C4", saved: "58000", worked: "57000" }],
    });
    expect(verification?.workbook?.formulaBlocks).toHaveLength(2);
    expect(Object.keys(verification?.pages ?? {}).length).toBeGreaterThan(8);
  });

  test("a sum that stops short of the figure beside its range is kept, though its result is right", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book
      .sheet("Costs")
      .text("B1", "Build cost")
      .text("A2", "Airport")
      .number("B2", 41000)
      .text("A3", "Harbour")
      .number("B3", 38000)
      .text("A4", "Railway Station")
      .number("B4", 52000)
      .text("A5", "All stations")
      .formula("B5", "SUM(B2:B3)", 79000);
    const result = await checkBook(core, await writeSourceFile(sources, "Costs.xlsx", book.xlsx()));
    const { client } = tableOf(result);
    const workbook = verificationOf(client.doc)?.workbook;
    expect(workbook).toMatchObject({
      checked: 1,
      differs: [],
      leftOut: [
        {
          cell: "Costs!B5",
          quote: "All stations\t79000",
          figures: [{ heading: "Railway Station", shown: "52000" }],
          more: 0,
        },
      ],
    });
    expect(workbook?.formulaBlocks).toContain(workbook?.leftOut?.[0]?.blockId);
  });

  test("only the rows with typed-in numbers are claims: a formula's number is the workbook's own working", async () => {
    const { core, path, sorted } = await setUp();
    const result = await checkBook(core, path);

    expect(result.result.kind).toBe("checked");

    // Nothing of the formula-only Total row is one: its figures are worked out again, and its label
    // only labels them (#3506).
    expect(sorted.flat()).toEqual(["Plan", RENT_2026, RENT_2027, SALARIES_2026, SALARIES_2027]);
  });

  test("a workbook that can't be read says so, and a sheet of formulas only is still checked", async () => {
    const { core, sources } = await setUp();
    const broken = await writeSourceFile(sources, "Broken.xlsx", "this is not a workbook");
    expect(await refusedBook(core, broken)).toEqual({ ok: false, reason: "unreadable" });

    const book = new WorkbookBuilder();
    book.sheet("Calc").number("A1", 2).formula("B1", "A1*3", 7).formula("C1", "A1+1", 3);
    const only = await writeSourceFile(sources, "Formulas.xlsx", book.xlsx());
    const result = await checkBook(core, only);
    const { client } = tableOf(result);
    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      checked: 2,
      differs: [{ cell: "Calc!B1", saved: "7", worked: "6" }],
    });
  });

  test("a large workbook above today's size limit is never refused and is checked sheet by sheet, with progress and Stop", async () => {
    const RENT_CLAIM = "Rent — Value: 14000";
    const SECOND_CLAIM = "Utilities — Value: 4200";
    const events: string[] = [];
    const seenProgress: { kind: string; done: number; total: number }[] = [];
    let coreRef: Core | null = null;
    let bookId = "";
    const plans: Record<string, Plan> = {
      [RENT_CLAIM]: { verdict: "supported", quote: "Rent is 14,000 a year." },
      [SECOND_CLAIM]: { verdict: "unsupported" },
    };
    const model = scriptedModel(
      (call) => {
        if (isCheckRun(call)) {
          const sentence = sentenceOf(call);
          events.push(`check:${sentence}`);
          if (coreRef && bookId) {
            void coreRef.checkStates([{ kind: "file", documentId: bookId }]).then(([state]) => {
              if (state)
                seenProgress.push({ kind: state.kind, done: state.done, total: state.total });
            });
          }
        }
        return checkReply(call, plans);
      },
      {
        generate(call) {
          if (call.question !== "find-claims") return checkGenerate(plans)(call);
          const listed = listedSentences(call.prompt);
          if (listed.some((each) => each.text === RENT_CLAIM)) events.push("sort:First");
          if (listed.some((each) => each.text === SECOND_CLAIM)) events.push("sort:Second");
          return {
            text: sortReply(call.prompt, (text) => (text in plans ? "claim" : "no")),
          };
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
    coreRef = core;

    // 2 sheets × 600 typed numbers = 1,200, more than the 1,000 one check once took.
    const large = new WorkbookBuilder();
    const first = large.sheet("First");
    first.text("A1", "Item").text("B1", "Value");
    first.text("A2", "Rent").number("B2", 14000);
    for (let row = 3; row <= 601; row++) first.text(`A${row}`, `Row ${row}`).number(`B${row}`, row);
    const second = large.sheet("Second");
    second.text("A1", "Item").text("B1", "Value");
    second.text("A2", "Utilities").number("B2", 4200);
    for (let row = 3; row <= 601; row++)
      second.text(`A${row}`, `Extra ${row}`).number(`B${row}`, row);
    const path = await writeSourceFile(sources, "Large.xlsx", large.xlsx());
    const [doc] = await addAndProcess(core, [path]);
    if (!doc) throw new Error("Large.xlsx wasn't added.");
    bookId = doc.id;

    const { start, client } = await checkFile(core, doc.id);
    expect(start.kind).toBe("app");
    expect(appResult(start)).toMatchObject({ kind: "checked", claims: 2, checked: 2 });
    expect(client).not.toBeNull();
    // Sheet 1's claim check finishes before Sheet 2 is sorted.
    expect(events.indexOf("sort:First")).toBeLessThan(events.indexOf(`check:${RENT_CLAIM}`));
    expect(events.indexOf(`check:${RENT_CLAIM}`)).toBeLessThan(events.indexOf("sort:Second"));
    expect(events.indexOf("sort:Second")).toBeLessThan(events.indexOf(`check:${SECOND_CLAIM}`));
    // Progress is reported while checking.
    expect(seenProgress.some((each) => each.kind === "checking" && each.total > 0)).toBe(true);
    const [doneState] = await core.checkStates([{ kind: "file", documentId: doc.id }]);
    expect(doneState).toMatchObject({ kind: "checked", done: 2, total: 2, look: 1 });

    // Stop during Sheet 1 keeps Sheet 1's finished result and never sorts Sheet 2.
    const stopEvents: string[] = [];
    const ROW_3 = "Row 3 — Value: 3";
    const secondRunPlans: Record<string, Plan> = {
      [RENT_CLAIM]: { verdict: "supported", quote: "Rent is 14,000 a year." },
      [ROW_3]: { verdict: "unsupported" },
      [SECOND_CLAIM]: { verdict: "unsupported" },
    };
    let stopCoreRef: Core | null = null;
    let stopBookId = "";
    const stopModel = scriptedModel(
      (call) => {
        if (isCheckRun(call)) {
          const sentence = sentenceOf(call);
          stopEvents.push(`check:${sentence}`);
          if (sentence === ROW_3 && stopCoreRef && stopBookId) {
            void stopCoreRef.stopItemCheck({ kind: "file", documentId: stopBookId });
          }
        }
        return checkReply(call, secondRunPlans);
      },
      {
        generate(call) {
          if (call.question !== "find-claims") return checkGenerate(secondRunPlans)(call);
          const listed = listedSentences(call.prompt);
          if (listed.some((each) => each.text === SECOND_CLAIM)) stopEvents.push("sort:Second");
          return {
            text: sortReply(call.prompt, (text) => (text in secondRunPlans ? "claim" : "no")),
          };
        },
      },
    );
    const stopCore = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(stopModel).createChatModel,
    });
    await stopCore.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const stopSources = await createTempDataFolder();
    await addAndProcess(stopCore, [
      await writeSourceFile(stopSources, "Costs.md", "# Costs\n\nRent is 14,000 a year.\n"),
    ]);
    stopCoreRef = stopCore;
    const stopPath = await writeSourceFile(stopSources, "StopLarge.xlsx", large.xlsx());
    const [stopDoc] = await addAndProcess(stopCore, [stopPath]);
    if (!stopDoc) throw new Error("StopLarge.xlsx wasn't added.");
    stopBookId = stopDoc.id;

    const { start: stopStart } = await checkFile(stopCore, stopDoc.id);
    expect(stopStart).toMatchObject({ kind: "app", result: { kind: "cancelled" } });
    expect(stopEvents).not.toContain("sort:Second");
    expect(stopEvents).not.toContain(`check:${SECOND_CLAIM}`);

    // A wide workbook of 4,200 items, more than the 4,000 one check once took, is also admitted.
    const wide = new WorkbookBuilder();
    const wideSheet = wide.sheet("Wide");
    for (let row = 1; row <= 600; row++) {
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
    const [wideDoc] = await addAndProcess(core, [widePath]);
    if (!wideDoc) throw new Error("Wide.xlsx wasn't added.");
    const wideStart = await checkFile(core, wideDoc.id);
    expect(wideStart.start.kind).toBe("app");
  });

  test("a workbook with nothing to check says so", async () => {
    const { core, sources } = await setUp();
    const book = new WorkbookBuilder();
    book.sheet("Notes").text("A1", "Prepared by the finance team.");
    const path = await writeSourceFile(sources, "Notes.xlsx", book.xlsx());

    expect(await refusedBook(core, path)).toEqual({ ok: false, reason: "no-text" });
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

    const result = await checkBook(core, path);
    const { client, blocks } = tableOf(result);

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

    const result = await checkBook(core, path);
    const { client, blocks } = tableOf(result);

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

    const result = await checkBook(core, path);
    const { client } = tableOf(result);

    expect(verificationOf(client.doc)?.workbook).toMatchObject({
      checked: 2,
      differs: [{ cell: "Budget!B4", saved: "2451000", worked: "2415000" }],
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

    const result = await checkBook(core, path);
    expect(result.result.kind).toBe("checked");

    // Row 2 (mixed row) emits every cell including formula D2, its label only labelling them (#3506);
    // row 3 (formula-only) skips ONLY formula C3 while keeping non-formula text cells A3, a label of
    // three words, and E3 ("Taken from the lease") (#3412, #3920).
    expect(sorted.flat()).toEqual([
      "Plan",
      RENT_2026,
      RENT_2027,
      "Rent — Total: 28000",
      "Item: Rent next year",
      "Rent next year — Note: Taken from the lease",
    ]);

    expect(result.result.kind).toBe("checked");
    expect(checkPrompts.join("\n")).toContain("Total: 28000");
  });

  // protects=a whole workbook is checked in one call, each sheet its own table, within the check's one limit on typed-in numbers (#3412); fails_when=only one sheet is read, a differing cell doesn't name its sheet, or the limit is counted a sheet at a time
  test("every sheet at once: each with something to check is a table under its name, a differing cell names its sheet, and the limit counts every sheet's numbers together", async () => {
    const { core, sources } = await setUp();
    const book = planWorkbook();
    book.sheet("Inputs").text("A1", "Tonnes").number("B1", 3450);
    const path = await writeSourceFile(sources, "Plan and inputs.xlsx", book.xlsx());

    const result = await checkBook(core, path);
    const { client, blocks } = tableOf(result);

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
    // The formula that differs needs a look, as the workbook's own card counts it.
    const added = (await core.listDocuments()).find(({ name }) => name === "Plan and inputs");
    expect(await core.checkStates([{ kind: "file", documentId: added?.id ?? "" }])).toMatchObject([
      { kind: "checked", look: 1 },
    ]);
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

    const result = await checkBook(core, path);
    const { client, blocks } = tableOf(result);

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

  // protects=a workbook whose cells are all inline strings with figures written as text is checked, and its value cells read as claims, while an empty or notes-only sheet still says there is nothing to check (#3575, #3920); fails_when=a text-only workbook returns no-text, a headerless row with a text figure is swallowed as a header, or a notes-only / headers-only sheet is checked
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
    const sheets = {
      Schedule: `<sheetData><row r="1">${inline("A1", "Term")}${inline("B1", "Clause")}${inline("C1", "Amount")}</row><row r="2">${inline("A2", "Liability cap")}${inline("B2", "Clause 12.1")}${inline("C2", "GBP 500,000")}</row><row r="3">${inline("A3", "Notice period")}${inline("B3", "Clause 15.2")}${inline("C3", "14 days")}</row></sheetData>`,
      Headerless: `<sheetData><row r="1">${inline("A1", "Revenue")}${inline("B1", "USD 1 million")}</row><row r="2">${inline("A2", "Liability cap")}${inline("B2", "GBP 500,000")}</row></sheetData>`,
      HeadersOnly: `<sheetData><row r="1">${inline("A1", "Term")}${inline("B1", "Amount")}</row></sheetData>`,
      SingleColumnNotes: `<sheetData><row r="1">${inline("A1", "Notes")}</row><row r="2">${inline("A2", "Prepared for internal review.")}</row></sheetData>`,
    };
    const bookOf = (name: keyof typeof sheets) =>
      writeSourceFile(
        sources,
        `${name}.xlsx`,
        xlsxPackage({ sheets: [{ name, xml: sheets[name] }] }),
      );

    expect(await refusedBook(core, await bookOf("HeadersOnly"))).toEqual({
      ok: false,
      reason: "no-text",
    });
    // Single-column col-A text sheets hold checkable col-A items under #3920 and are not rejected as no-text.
    await checkBook(core, await bookOf("SingleColumnNotes"));
    sorted.length = 0;

    const verified = await checkBook(core, await bookOf("Schedule"));
    expect(verified.result.kind).toBe("checked");
    expect(sorted.flat()).toEqual([
      "Schedule",
      CAP_CLAUSE,
      CAP_AMOUNT,
      NOTICE_CLAUSE,
      NOTICE_AMOUNT,
    ]);

    const headerless = await checkBook(core, await bookOf("Headerless"));
    const { blocks } = tableOf(headerless);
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

    const verified = await checkBook(core, path);
    const { client } = tableOf(verified);
    expect(verificationOf(client.doc)?.sheets).toMatchObject({
      1: expect.stringContaining("Row 2: Rent | 14000 | 14000"),
    });

    expect(verified.result).toMatchObject({ kind: "checked" });
    expect(sortSystems[0]).toBe(FIND_WORKBOOK_CLAIMS_INSTRUCTIONS);
    expect(sortSystems[0]).toContain("A row of a workbook's sheet");
    expect(sortPrompts.join("\n")).toContain('"sheets"');
    expect(sortPrompts.join("\n")).toContain("Row 2: Rent | 14000 | 14000");

    const joined = checkPrompts.join("\n");
    expect(joined).toContain("<sheet>");
    expect(joined).toContain(RENT_2026);
    expect(joined).not.toContain(`<sentence>\n${SALARIES_2026}`);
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
    await checkBook(core, formulasPath);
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
    const numberedResult = await checkBook(core, numberedPath);
    expect(["checked", "nothing"]).toContain(numberedResult.result.kind);
    // "Lease agreement" is the row's label, though not in its first column: it only labels 14000 (#3506).
    expect(sorted.splice(0).flat()).toEqual(["Sources", "#: 1", "Lease agreement — Amount: 14000"]);

    const { client } = tableOf(numberedResult);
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
    const verified = await checkBook(core, path);
    expect(["checked", "nothing"]).toContain(verified.result.kind);
    expect(sorted.flat()).toEqual([
      "Terms",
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
    const verified = await checkBook(core, path);

    const { client } = tableOf(verified);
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

    expect(["checked", "nothing"]).toContain(verified.result.kind);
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
    const multi = await checkBook(core, multiPath);
    const multiClient = multi.client;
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
    const verified = await checkBook(core, path);
    const client = verified.client;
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
    const ver = await checkBook(core, path);

    const client = ver.client;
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

    // The check actually sent the past-cut unit line to the model!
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
    const ver = await checkBook(core, path);

    const client = ver.client;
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

    // The sort had Notes Row 156 in the batch containing Summary!B2.
    expect(
      sortPrompts.some(
        (prompt) => prompt.includes("120") && prompt.includes("Row 156: Units | £ thousands"),
      ),
    ).toBe(true);

    // The check sent Notes Row 156 alongside Summary!B2.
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
    const ver = await checkBook(core, path);

    const client = ver.client;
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
    const rawVer = await checkBook(core, rawPath);
    const rawClient = rawVer.client;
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
