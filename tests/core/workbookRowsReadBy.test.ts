import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import * as standing from "../../src/core/answers/checks/standing";
import { BLOCK_ID_ATTRIBUTE, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { workbookTablesFromDoc } from "../../src/renderer/src/editor/workbookCells";
import { readNoteState } from "../../src/renderer/src/noteState";
import { readClaimCheck, storedCheck } from "../../src/shared/claimChecks";
import { countingCheckOf } from "../../src/shared/markKeys";
import { readMindCheck, WORKBOOK_ROWS_KEY } from "../../src/shared/mindCheck";
import { verificationOf } from "../../src/shared/verification";
import { parseWorkbookSkipKey, workbookReadBy } from "../../src/shared/workbookTable";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

/**
 * A Note made from a workbook, checked by an outside agent that says which figures each row of
 * `sheets` without figures applies to (#3986): a change to one of those rows asks a new check of
 * the figures it applies to and of no others; a row it leaves out applies to every figure, as
 * before rows were asked.
 */

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/**
 * What the agent reports, besides each figure's verdict: what each row without figures applies to,
 * however it writes it.
 */
interface Reading {
  rows?: unknown;
}

const RENT = "Rent for 2026 is 14000.";
const MOORINGS = "Moorings for 2026 cost 2200.";

function* elementsOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlElement> {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    yield child;
    yield* elementsOf(child);
  }
}

/** Two sheets: a unit row and a note row on the first, a note row on the second. */
function harbourBudget(book: WorkbookBuilder) {
  book
    .sheet("Inputs")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A3", "Moorings")
    .number("B3", 2200)
    .text("A5", "Units")
    .text("B5", "£ thousands")
    .text("A6", "Figures are budgets.");
  book
    .sheet("Costs")
    .text("A1", "Cost line")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A4", "Costs exclude VAT.");
}

/** Rent and Fuel under a units row and a note on Fuel; Rent on a second sheet under a VAT note. */
function fuelBudget(book: WorkbookBuilder) {
  book
    .sheet("Budget")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A4", "Fuel")
    .number("B4", 2200)
    .text("A8", "Units")
    .text("B8", "£ thousands")
    .text("A9", "Fuel includes harbour dues.");
  book
    .sheet("Costs")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A8", "Costs exclude VAT.");
}

/** `fuelBudget` with a figure on row 8, Moorings, and its units row and fuel note below it. */
function mooringsBudget(book: WorkbookBuilder) {
  book
    .sheet("Budget")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A4", "Fuel")
    .number("B4", 2200)
    .text("A8", "Moorings")
    .number("B8", 2200)
    .text("A9", "Units")
    .text("B9", "£ thousands")
    .text("A10", "Fuel includes harbour dues.");
  book
    .sheet("Costs")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A8", "Costs exclude VAT.");
}

async function workbookNote(build = harbourBudget) {
  const { core, coast, writer, files } = await started();
  for (const provider of await core.listChatProviders()) await core.deleteChatProvider(provider.id);
  const agent = await connectLegacyAgent(writer.launch);
  const book = new WorkbookBuilder();
  build(book);
  const path = join(files, "Harbour budget.xlsx");
  await writeFile(path, book.xlsx());
  const handed = structured<Handed>(await handOver(agent, { path, folderId: coast.id }));
  if (!handed.mindId) throw new Error("The workbook wasn't checked.");
  // A check Note made before a file's check was kept with the file (#4170), as the User still has.
  const made = await connectToMind(core, handed.mindId);
  await made.settled();
  const note = await core.createMind({ title: "Harbour budget", folderId: coast.id });
  await core.applyMindUpdate(note.id, Y.encodeStateAsUpdate(made.doc));
  const mindId = note.id;
  const client = await connectToMind(core, mindId);
  await client.settled();

  const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "rent moorings 2026" } }),
  );
  const notes = passages.filter((each) => each.document === "Harbour budget notes");
  const cite = async (quote: string) => {
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: notes.map(({ passageId }) => ({ passageId, quote })) },
      }),
    );
    return citations.find((each) => each.cite !== null)?.cite;
  };

  /**
   * Checks the Note as the agent does once the User asks it, all it is given; each report's reply, the figures drawn and
   * every cell it asks of.
   */
  const check = async ({ rows }: Reading = {}) => {
    const replies: Record<string, unknown>[] = [];
    const drawn: string[] = [];
    const asked: string[] = [];
    const sheets: string[] = [];
    const hows: string[] = [];
    const rowTexts = new Map<string, string>();
    for (;;) {
      await core.askAgent({ pairingId: writer.pairing.id, mindId, ask: { kind: "check" } });
      const given = structured<{
        task?: string;
        how?: string;
        sentences?: { n: number; text: string; cell?: string; rowText?: string }[];
        sheets?: string[];
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      const sentences = given.sentences ?? [];
      sheets.push(...(given.sheets ?? []));
      if (given.how !== undefined) hows.push(given.how);
      for (const { cell, rowText } of sentences) if (cell && rowText) rowTexts.set(cell, rowText);
      if (!given.task || sentences.length === 0) break;
      const results = [];
      for (const { n, text, cell } of sentences) {
        asked.push(cell ?? text);
        if (text === "14000" || text === "2200") {
          drawn.push(cell ?? text);
          const cites = [await cite(text === "14000" ? RENT : MOORINGS)];
          results.push({ n, verdict: "supported", cites });
        } else results.push({ n, verdict: "nothing to check" });
      }
      replies.push(
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: given.task, results, ...(rows !== undefined && { rows }) },
          }),
        ),
      );
    }
    await client.settled();
    return { replies, drawn, asked, sheets, hows, rowTexts };
  };

  /** Each figure's mark as the Note shows it, in the workbook's order. */
  const marks = async () => {
    await client.settled();
    const documents = await core.listDocuments();
    const { lines } = await core.judgedWithNow(mindId);
    const { claims } = claimsOf(readMind(client), {
      footing: "not-yet-known",
      versions: new Map(documents.map((each) => [each.id, each.contentHash])),
      folderId: coast.id,
      scope: null,
      judgedNow: new Map(Object.entries(lines)),
    });
    return claims.map(({ sentence, shown }) => `${sentence.text.trim()}: ${shown.state}`);
  };

  /** How many lines the Note's page counts as not checked. */
  const pageNotChecked = async () => {
    await client.settled();
    const { health } = readNoteState({
      doc: client.doc,
      cellFigures: [],
      footing: [],
      documents: null,
      keptCitationTexts: [],
      folderId: coast.id,
    });
    return health.toCheck.length;
  };

  /** Each figure's check as its mark keeps it, in the workbook's order. */
  const stored = () => {
    const kept: Record<string, unknown>[] = [];
    for (const element of elementsOf(client.blocks))
      for (const text of element.toArray()) {
        if (!(text instanceof Y.XmlText)) continue;
        for (const run of text.toDelta() as { attributes?: Record<string, unknown> }[]) {
          const key = countingCheckOf(run.attributes)?.key;
          const value = key ? run.attributes?.[key] : undefined;
          if (value && typeof value === "object") kept.push(value as Record<string, unknown>);
        }
      }
    return kept;
  };

  /** Writes `to` over the cell, or the line of a cell, that reads `from`, as the User types it. */
  const edit = (from: string, to: string) =>
    client.doc.transact(() => {
      const cell = [...elementsOf(client.blocks)].find(
        (each) => each.nodeName === "paragraph" && each.toString().includes(`>${from}<`),
      );
      const text =
        cell?.toArray().find((each) => each instanceof Y.XmlText && each.toString() === from) ??
        cell?.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error(`No cell reads "${from}".`);
      text.delete(0, text.length);
      text.insert(0, to);
    });

  /**
   * Adds a row of `cells` to the Note's table after the row of the cell that reads `after`; a
   * cell's lines, split at "\n", are kept apart by a line break, or each in a paragraph of its own.
   */
  const addRow = (
    after: string,
    cells: readonly string[],
    lines: "break" | "paragraphs" = "break",
  ) =>
    client.doc.transact(() => {
      const cell = [...elementsOf(client.blocks)].find(
        (each) => each.nodeName === "paragraph" && each.toString().includes(`>${after}<`),
      );
      const row = cell?.parent?.parent;
      const table = row?.parent;
      if (!(row instanceof Y.XmlElement) || !(table instanceof Y.XmlElement)) {
        throw new Error(`No row holds "${after}".`);
      }
      const paragraphOf = (id: string, words: (Y.XmlText | Y.XmlElement)[]) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, id);
        paragraph.insert(0, words);
        return paragraph;
      };
      const added = new Y.XmlElement("tableRow");
      added.insert(
        0,
        cells.map((text, index) => {
          const [first = "", ...rest] = text.split("\n");
          const tableCell = new Y.XmlElement("tableCell");
          tableCell.insert(
            0,
            lines === "break"
              ? [
                  paragraphOf(`added-${text}-${index}`, [
                    new Y.XmlText(first),
                    ...rest.flatMap((line) => [new Y.XmlElement("hardBreak"), new Y.XmlText(line)]),
                  ]),
                ]
              : [first, ...rest].map((line, at) =>
                  paragraphOf(`added-${text}-${index}${at === 0 ? "" : `-${at}`}`, [
                    new Y.XmlText(line),
                  ]),
                ),
          );
          return tableCell;
        }),
      );
      table.insert(table.toArray().indexOf(row) + 1, [added]);
    });

  /** The paragraph reading `words`, its table cell, and the cell's block that holds it. */
  const cellReading = (words: string) => {
    const first = [...elementsOf(client.blocks)].find(
      (each) => each.nodeName === "paragraph" && each.toString().includes(`>${words}<`),
    );
    let block: Y.XmlElement | undefined = first;
    const inCell = (node: Y.XmlElement) => ["tableCell", "tableHeader"].includes(node.nodeName);
    while (block?.parent instanceof Y.XmlElement && !inCell(block.parent)) block = block.parent;
    const cell = block?.parent;
    if (!first || !block || !(cell instanceof Y.XmlElement)) {
      throw new Error(`No cell reads "${words}".`);
    }
    return { first, cell, block };
  };

  /**
   * Adds `words` as a further line of the cell whose first line reads `after`: after a line
   * break, in a paragraph of its own, or as the one item of a list.
   */
  const addLine = (
    after: string,
    words: string,
    lines: "break" | "paragraph" | "list",
    above = false,
  ) =>
    client.doc.transact(() => {
      const { first, cell, block } = cellReading(after);
      if (lines === "break") {
        first.insert(first.length, [new Y.XmlElement("hardBreak"), new Y.XmlText(words)]);
        return;
      }
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, `line-${words}`);
      paragraph.insert(0, [new Y.XmlText(words)]);
      let added = paragraph;
      if (lines === "list") {
        const item = new Y.XmlElement("listItem");
        item.insert(0, [paragraph]);
        added = new Y.XmlElement("bulletList");
        added.insert(0, [item]);
      }
      cell.insert(cell.toArray().indexOf(block) + (above ? 0 : 1), [added]);
    });

  /** Turns the paragraph reading `words` into the one item of a list, as the editor's list button does. */
  const listFirst = (words: string) =>
    client.doc.transact(() => {
      const { first, cell, block } = cellReading(words);
      const paragraph = new Y.XmlElement("paragraph");
      for (const [name, value] of Object.entries(first.getAttributes())) {
        if (value !== undefined) paragraph.setAttribute(name, value);
      }
      paragraph.insert(0, [new Y.XmlText(words)]);
      const item = new Y.XmlElement("listItem");
      item.insert(0, [paragraph]);
      const list = new Y.XmlElement("bulletList");
      list.insert(0, [item]);
      const at = cell.toArray().indexOf(block);
      cell.delete(at, 1);
      cell.insert(at, [list]);
    });

  /** Takes away the Note's table row of the cell that reads `text`. */
  const removeRow = (text: string) =>
    client.doc.transact(() => {
      const cell = [...elementsOf(client.blocks)].find(
        (each) => each.nodeName === "paragraph" && each.toString().includes(`>${text}<`),
      );
      const row = cell?.parent?.parent;
      const table = row?.parent;
      if (!(row instanceof Y.XmlElement) || !(table instanceof Y.XmlElement)) {
        throw new Error(`No row holds "${text}".`);
      }
      table.delete(table.toArray().indexOf(row), 1);
    });

  return {
    client,
    check,
    marks,
    pageNotChecked,
    stored,
    edit,
    addRow,
    addLine,
    listFirst,
    removeRow,
  };
}

const CHECKED = ["14000: supported", "2200: supported", "14000: supported"];

/**
 * The records the marks of `fuelBudget`'s figures keep, read back with the agent given each row as
 * "Row 4" and again as "Budget!4": the same, byte for byte.
 */
const FUEL_RECORDS = [
  { judgedWith: "cmn3xrbkpz", judgedRows: "1puc2wi9emb\nBudget!8" },
  { judgedWith: "229l71qvxpv", judgedRows: "2dwbnkni01i\nBudget!8\nBudget!9" },
  { judgedWith: "9iiksj2wb1", judgedRows: "rmmldtu6dq\nCosts!8" },
];
const ALL_ASK = ["14000: needs-recheck", "2200: needs-recheck", "14000: needs-recheck"];

/** `fuelBudget`'s units row and fuel note narrowed to Fuel; the VAT note to its sheet. */
const FUEL_NOTE = { "Budget!8": ["Budget!4"], "Budget!9": ["Budget!4"], "Costs!8": "all" };

/** The note row applies to Moorings alone; the units row and the costs note to their sheets. */
const NARROWED = { "Inputs!5": "all", "Inputs!6": ["Inputs!3"], "Costs!4": "all" };

describe("A workbook's figure, read by the rows without figures that apply to it (#3986)", () => {
  // protects=the line above the sheets names the rows without figures, the column headings and figure rows never among them; fails_when=the agent isn't told which rows to answer for, or is asked of a row with a figure in it
  test("the agent is given the rows without figures, by the names it sends back", async () => {
    const note = await workbookNote();
    const { sheets } = await note.check();
    expect(sheets[0]).toMatch(/^Rows without figures: Inputs!5, Inputs!6, Costs!4\. /);
    expect(sheets[0]).toContain(
      'rows, give the figures each applies to: {"Inputs!5": "all", "Sheet!9"',
    );
    expect(sheets.slice(1).join("\n")).toContain("Inputs!5: Units | £ thousands");
  });

  // protects=a row said to apply to one figure asks a new check of that figure alone when it changes; a row said "all" of every figure on its sheet; fails_when=every figure of the workbook asks a new check, or the figure the row applies to stays Supported
  test("asks a new check of the figures a changed row applies to, and only them", async () => {
    const note = await workbookNote();
    const { drawn } = await note.check({ rows: NARROWED });
    expect(drawn).toEqual(["Inputs!B2", "Inputs!B3", "Costs!B2"]);
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("Figures are budgets.", "Figures are forecasts.");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: needs-recheck",
      "14000: supported",
    ]);
    note.edit("Figures are forecasts.", "Figures are budgets.");
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("£ thousands", "£ millions");
    expect(await note.marks()).toEqual([
      "14000: needs-recheck",
      "2200: needs-recheck",
      "14000: supported",
    ]);
    note.edit("£ millions", "£ thousands");
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("Costs exclude VAT.", "Costs include VAT.");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: supported",
      "14000: needs-recheck",
    ]);
    expect((await note.check({ rows: NARROWED })).drawn).toEqual(["Costs!B2"]);
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("Moorings", "Berths");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: needs-recheck",
      "14000: supported",
    ]);
  });

  // protects=#5002: a row edited so that it applies to more figures has them read again with its new words in the next check, and a check that says nothing of it has all of them; fails_when=a figure keeps a result read without a row the agent has just said applies to it, or another sheet's is asked again
  test("a row whose new words apply to more figures asks them again", async () => {
    const note = await workbookNote();
    await note.check({ rows: NARROWED });
    note.edit("Figures are budgets.", "All figures here are in euros.");
    const wider = { ...NARROWED, "Inputs!6": "all" };
    expect((await note.check({ rows: wider })).drawn).toEqual(["Inputs!B3", "Inputs!B2"]);
    expect(await note.marks()).toEqual(CHECKED);
    expect((await note.check({ rows: { ...wider, "Costs!4": "every one" } })).asked).toEqual([]);

    note.edit("Costs exclude VAT.", "Costs include VAT.");
    expect((await note.check()).drawn).toEqual(["Costs!B2", "Inputs!B2", "Inputs!B3"]);
    expect(await note.marks()).toEqual(CHECKED);
  });

  // protects=#5002: a workbook checked before a check kept its rows' words has the figures read under other words asked again too, once; fails_when=an update leaves those results standing for good, or a workbook nobody edited is asked again
  test("a workbook checked by an older build asks its figures again the same way", async () => {
    const note = await workbookNote();
    await note.check({ rows: NARROWED });
    const forget = () => note.client.doc.getMap(MIND_SETTINGS_FIELD).delete(WORKBOOK_ROWS_KEY);
    forget();
    note.edit("Moorings", "Berths");
    expect((await note.check({ rows: { ...NARROWED, "Inputs!6": "all" } })).drawn).toEqual([
      "Inputs!B3",
    ]);
    forget();
    note.edit("Figures are budgets.", "All figures here are in euros.");
    expect((await note.check({ rows: { ...NARROWED, "Inputs!6": "all" } })).drawn).toEqual([
      "Inputs!B3",
      "Inputs!B2",
    ]);
    expect((await note.check({ rows: NARROWED })).asked).toEqual([]);
  });

  // protects=a row left out, or an answer for it that can't be read (not "all", not a list, an empty list, or a list with one entry that names no row with a figure), applies to every figure, and the reply says what to send instead; a report with no rows keeps the record from before; fails_when=a figure stays Supported after a row nobody narrowed in a way the code reads changes
  test("a row left out or not read applies to every figure", async () => {
    const note = await workbookNote();
    const { replies } = await note.check({
      rows: { "Inputs!5": "most", "Inputs!6": [], "Costs!4": ["Costs!2", "Rent", "Inputs!5"] },
    });
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? []).sort()).toEqual(
      ["Inputs!5", "Inputs!6", "Rent"].sort(),
    );
    const next = String(replies[0]?.next);
    expect(next).toContain(
      "Not read in rows: Inputs!5, Inputs!6. Give each row one answer, “all” or a list of the figures it applies to;",
    );
    expect(next).toContain(
      "Not read in rows: Rent, Inputs!5. Name a figure by its row as sheets names it, such as “Inputs!2”, not by its label",
    );
    for (const [from, to] of [
      ["£ thousands", "£ millions"],
      ["Figures are budgets.", "Figures are forecasts."],
      ["Costs exclude VAT.", "Costs include VAT."],
    ] as const) {
      note.edit(from, to);
      expect(await note.marks()).toEqual(ALL_ASK);
      note.edit(to, from);
      expect(await note.marks()).toEqual(CHECKED);
    }

    const before = await workbookNote();
    await before.check();
    expect(before.stored().map((check) => check.judgedRows)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    before.edit("Costs exclude VAT.", "Costs include VAT.");
    expect(await before.marks()).toEqual(ALL_ASK);
  });

  // protects=a figure named by its label, as one model sent it, is not read: the row it was given for applies to every figure until the figure is named by its row; fails_when=the row the model said it read the figure by is edited and the figure stays Supported
  test("a figure named by its label: the row applies to every figure until it is named by its row", async () => {
    const note = await workbookNote(fuelBudget);
    const byLabel = { "Budget!8": "all", "Budget!9": ["Fuel"], "Costs!8": "all" };
    const { sheets, replies } = await note.check({ rows: byLabel });
    expect(sheets[0]).toMatch(/^Rows without figures: Budget!8, Budget!9, Costs!8\. /);
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Fuel"]);
    expect(String(replies[0]?.next)).toContain("such as “Budget!2”, not by its label");
    note.edit("Fuel includes harbour dues.", "Fuel excludes harbour dues.");
    expect(await note.marks()).toEqual(ALL_ASK);

    const byRow = { "Budget!8": "all", "Budget!9": ["Budget!4"], "Costs!8": "all" };
    const again = await note.check({ rows: byRow });
    expect(again.drawn).toEqual(["Budget!B2", "Budget!B4", "Costs!B2"]);
    expect(again.replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual([]);
    note.edit("Fuel excludes harbour dues.", "Fuel includes harbour dues.");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: needs-recheck",
      "14000: supported",
    ]);
  });

  // protects=a figure named by its cell is read as its row, and a cell that holds no figure (its label's) is not read, so the row applies to every figure; fails_when=a narrowing by a figure's cell isn't kept, or one by a label's cell leaves the figures Supported after the note changes
  test("a figure named by its cell is read as its row; a cell without a figure is not", async () => {
    const note = await workbookNote(fuelBudget);
    const byCell = { "Budget!8": "all", "Budget!9": ["Budget!B4"], "Costs!8": "all" };
    const { replies } = await note.check({ rows: byCell });
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual([]);
    note.edit("Fuel includes harbour dues.", "Fuel excludes harbour dues.");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: needs-recheck",
      "14000: supported",
    ]);

    const byLabelCell = await workbookNote(fuelBudget);
    const told = await byLabelCell.check({
      rows: { "Budget!8": "all", "Budget!9": ["Budget!A4"], "Costs!8": "all" },
    });
    expect(told.replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Budget!A4"]);
    byLabelCell.edit("Fuel includes harbour dues.", "Fuel excludes harbour dues.");
    expect(await byLabelCell.marks()).toEqual(ALL_ASK);
  });

  // protects=column headings, its own sheet's and another's, ask every figure when they change, as before rows were asked: no answer speaks of them; fails_when=an edit of one sheet's headings leaves another sheet's figures Supported
  test("a sheet's column headings apply to every figure", async () => {
    const note = await workbookNote();
    await note.check({ rows: NARROWED });
    for (const [from, to] of [
      ["Cost line", "Cost item"],
      ["Item", "Line"],
    ] as const) {
      note.edit(from, to);
      expect(await note.marks()).toEqual(ALL_ASK);
      note.edit(to, from);
      expect(await note.marks()).toEqual(CHECKED);
    }
  });

  // protects=a row that comes to hold no figure, or one that stops, asks every figure again, so a narrowing never outlives the rows it was made over; fails_when=a figure stays Supported once the rows without figures are not the ones its check was given
  test("rows without figures that change in number ask every figure again", async () => {
    const note = await workbookNote();
    await note.check({ rows: NARROWED });
    // The units row comes to hold a figure: no longer a row without figures, it asks Costs too.
    note.edit("£ thousands", "GBP 500,000");
    expect(await note.marks()).toEqual(ALL_ASK);
  });

  // protects=a framing row with a figure in it, a scale factor beside its label, is no row the agent answers for and applies to every figure, as before rows were asked; fails_when=the line names it, or an edit of the scale factor leaves the figures it scales Supported
  test("a unit line with a figure in it applies to every figure", async () => {
    const note = await workbookNote((book) => {
      book
        .sheet("Inputs")
        .text("A1", "Item")
        .text("B1", "2026")
        .text("A2", "Rent")
        .number("B2", 14000)
        .text("A3", "Moorings")
        .number("B3", 2200)
        .text("A5", "Scale factor")
        .number("B5", 1000)
        .text("A6", "Figures are budgets.");
    });
    const { sheets } = await note.check({ rows: { "Inputs!6": ["Inputs!3"] } });
    expect(sheets[0]).toMatch(/^Rows without figures: Inputs!6\. /);
    expect(await note.marks()).toEqual(["14000: supported", "2200: supported"]);
    note.edit("1000", "1");
    expect(await note.marks()).toEqual(["14000: needs-recheck", "2200: needs-recheck"]);
  });

  // protects=a cell found nothing to check follows the same rows as a figure, so an edit asks it again only where a changed row applies to it; fails_when=every text cell of the workbook is asked again after any edit of a row without figures, or one a changed row applies to stays skipped
  test("a cell with nothing to check, read by the rows that apply to it", async () => {
    const note = await workbookNote();
    await note.check({ rows: NARROWED });

    note.edit("Figures are budgets.", "Figures are forecasts.");
    expect((await note.check({ rows: NARROWED })).asked.sort()).toEqual(["Inputs!A6", "Inputs!B3"]);

    note.edit("Costs exclude VAT.", "Costs include VAT.");
    expect((await note.check({ rows: NARROWED })).asked.sort()).toEqual(["Costs!A4", "Costs!B2"]);
  });

  // protects=a build before #3986 reads only a cell's whole-sheet skip, so it is kept beside the one by rows; fails_when=a cell skipped by the rows it was read by has no whole-sheet skip, and those builds ask it again
  test("a cell with nothing to check keeps its whole-sheet skip beside the one by rows", async () => {
    const note = await workbookNote();
    await note.check({ rows: NARROWED });
    const skips = (readMindCheck(note.client.doc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? [])
      .flatMap((entry) => parseWorkbookSkipKey(entry) ?? [])
      .map((skip) => ({ cell: `${skip.blockId}:${skip.sentenceIndex}`, byRows: !skip.basisHash }));
    const byRows = skips.filter((skip) => skip.byRows).map((skip) => skip.cell);
    const bySheet = skips.filter((skip) => !skip.byRows).map((skip) => skip.cell);
    expect(byRows).toHaveLength(3);
    expect(bySheet.sort()).toEqual(byRows.sort());
  });

  // protects=where the line above sheets asks rows, the sentence that lists what a report holds asks it too, beside the task; a workbook with no row without figures is told as before; fails_when=a model that builds its report from that sentence alone is never asked for rows, or one is asked for rows it can't give
  test("the report's instruction asks rows beside the task, only when the sheets list rows", async () => {
    const asked = await (await workbookNote()).check();
    expect(asked.hows[0]).toContain(
      'Then call `report_check` with the task given here, `rows` (for each row the line above `sheets` lists, "all" or the figures it applies to) and a result for every one of its sentences: ',
    );
    const none = await (
      await workbookNote((book) => {
        book
          .sheet("Budget")
          .text("A1", "Item")
          .text("B1", "2026")
          .text("A2", "Rent")
          .number("B2", 14000);
      })
    ).check();
    expect(none.sheets[0]).not.toMatch(/^Rows without figures/);
    expect(none.hows[0]).toContain(
      "Then call `report_check` with the task given here and a result for every one of its sentences: ",
    );
    expect(none.hows[0]).not.toContain("`rows`");
  });

  // protects=a key that isn't a row without figures is said back, with what to send instead, and changes nothing; a row's name is read however the sheet is quoted or cased, and a figure by its cell or row number on the row's sheet; fails_when=the reply is silent about them, tells the agent to name a figure by its row instead of a label it never wrote, or the record names a row nobody was given
  test("named but not given: said back, and left out", async () => {
    const note = await workbookNote();
    const { replies } = await note.check({
      rows: {
        "Inputs!5": "all",
        "Inputs!9": "all",
        "Sheet!9": ["Sheet!4", "Sheet!5"],
        "'Inputs'!6": ["B3", 3],
        "costs!4": "all",
      },
    });
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? []).sort()).toEqual(
      ["Inputs!9", "Sheet!9"].sort(),
    );
    const next = String(replies[0]?.next);
    expect(next).toContain(
      "Not read in rows: Inputs!9, Sheet!9, which the line above sheets doesn’t list as rows without figures. Answer only for the rows it lists, by the names it gives them.",
    );
    expect(next).not.toContain("not by its label");
    expect(note.stored().map((check) => String(check.judgedRows).split("\n").slice(1))).toEqual([
      ["Inputs!5"],
      ["Inputs!5", "Inputs!6"],
      ["Costs!4"],
    ]);
  });
});

describe("lines of a workbook's sheets that no report can name (#3986)", () => {
  // protects=with rows that narrow nothing, every edit, a row added in the Note among them, asks the same figures again as a report with no rows, which is what checks before rows were asked do; fails_when=a row added, changed or taken away in the Note leaves a figure Supported only because the report gave rows
  test("with rows that narrow nothing, an edit asks the same figures as with no rows", async () => {
    const withRows = await workbookNote();
    const withNone = await workbookNote();
    const both = async (step: (note: Awaited<ReturnType<typeof workbookNote>>) => void) => {
      step(withRows);
      step(withNone);
      const shown = await withRows.marks();
      expect(shown).toEqual(await withNone.marks());
      await withRows.check({ rows: {} });
      await withNone.check();
      return shown;
    };
    await withRows.check({ rows: {} });
    await withNone.check();

    expect(
      await both((note) => note.addRow("Figures are budgets.", ["Note", "In £ millions."])),
    ).toEqual(ALL_ASK);
    expect(await both((note) => note.edit("In £ millions.", "In £ thousands."))).toEqual(ALL_ASK);
    expect(
      await both((note) => note.addRow("Costs exclude VAT.", ["Scale factor", "1000"])),
    ).toEqual(expect.arrayContaining(["2200: needs-recheck"]));
    await both((note) => note.addRow("Moorings", ["Fees", "500"]));
    await both((note) => note.edit("500", "600"));
    expect(await both((note) => note.removeRow("In £ thousands."))).toEqual(
      expect.arrayContaining(["2200: needs-recheck"]),
    );
  });

  // protects=a row added in the Note is no row the agent can answer for, so it applies to every figure however the report narrowed the others: adding it, changing it, taking it away; fails_when=a report that narrows the rows it was given leaves a figure Supported after the User adds a unit or note row in the Note
  test("a row added in the Note applies to every figure, however the rows were narrowed", async () => {
    const after = await workbookNote();
    await after.check({ rows: { "Inputs!5": "all", "Costs!4": "all" } });
    after.addRow("Figures are budgets.", ["Note", "In £ millions."]);
    expect(await after.marks()).toEqual(ALL_ASK);

    const note = await workbookNote();
    note.addRow("Figures are budgets.", ["Note", "In £ millions."]);
    const { sheets } = await note.check({ rows: NARROWED });
    expect(sheets[0]).toMatch(/^Rows without figures: Inputs!5, Inputs!6, Costs!4\. /);
    expect(sheets.slice(1).join("\n")).toContain(
      "Inputs!6: Figures are budgets.\nNote | In £ millions.",
    );
    expect(await note.marks()).toEqual(CHECKED);
    note.edit("In £ millions.", "In £ thousands.");
    expect(await note.marks()).toEqual(ALL_ASK);
    await note.check({ rows: NARROWED });
    expect(await note.marks()).toEqual(CHECKED);
    note.removeRow("In £ thousands.");
    expect(await note.marks()).toEqual(ALL_ASK);
  });

  // protects=a row added in the Note whose first cell reads "Row 8: …" is shown as typed, never under the name of the file's row 8, and that row of the file is no longer one the agent answers for, so an answer about either counts for every figure; fails_when=the agent is shown two rows named Budget!8, and its answer about the added one narrows the file's units row, so editing the units row leaves Rent Supported
  test("a row added in the Note is shown as typed, and the row it reads like isn't answered for", async () => {
    const note = await workbookNote(fuelBudget);
    note.addRow("Fuel includes harbour dues.", ["Row 8: Fuel excludes duty."]);
    const { sheets, replies } = await note.check({ rows: FUEL_NOTE });
    const given = sheets.slice(1).join("\n");
    expect(given).toContain("Budget!9: Fuel includes harbour dues.\nRow 8: Fuel excludes duty.");
    expect(given).toContain("\nRow 8: Units | £ thousands");
    expect(given).not.toContain("Budget!8:");
    expect(sheets[0]).toMatch(/^Rows without figures: Budget!9, Costs!8\. /);
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Budget!8"]);
    expect(await note.marks()).toEqual(CHECKED);
    note.edit("£ thousands", "£ millions");
    expect(await note.marks()).toEqual(ALL_ASK);
  });

  // protects=a row added in the Note that repeats a row of the file, as the file gives it or as sheets does, or begins with its name, can't be told from it, so that row isn't answered for and both count for every figure: it only ever asks more; fails_when=an answer meant for either narrows the file's row, so an edit to either leaves a figure Supported
  test("a row added in the Note that repeats a row of the file only ever asks more", async () => {
    for (const cells of [
      ["Budget!8: Units", "£ thousands"],
      ["Row 8: Units", "£ thousands"],
      ["budget!8: Fuel excludes duty."],
    ]) {
      const note = await workbookNote(fuelBudget);
      note.addRow("Units", cells);
      const { replies } = await note.check({ rows: FUEL_NOTE });
      expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Budget!8"]);
      expect(await note.marks()).toEqual(CHECKED);
      note.edit("£ thousands", "£ millions");
      expect(await note.marks()).toEqual(ALL_ASK);
      await note.check({ rows: FUEL_NOTE });
      note.edit(String(cells[0]), `${cells[0]} again`);
      expect(await note.marks()).toEqual(ALL_ASK);
    }
  });

  // protects=a row added in the Note whose first cell holds a line break is known line by line: its first line, which reads like the file's row 8, is shown as typed beside that row, and an edit to any of its lines or to the file's row asks every figure again, wherever the row is added and whether row 8 holds a figure or not; fails_when=the first line is shown as "Budget!8: …" and read as the file's row 8, so an edit to it, or to the file's row 8 when the added row comes first, leaves figures Supported
  test("a row added in the Note over two lines is known by each of them", async () => {
    const ADDED = "Row 8: Fuel excludes duty.\nDomestic only";
    for (const after of ["Fuel includes harbour dues.", "Fuel"]) {
      const note = await workbookNote(fuelBudget);
      note.addRow(after, [ADDED]);
      const { sheets, replies } = await note.check({ rows: FUEL_NOTE });
      const given = sheets.slice(1).join("\n");
      expect(given).toContain("\nRow 8: Fuel excludes duty.\nDomestic only\n");
      expect(given).toContain("\nRow 8: Units | £ thousands");
      expect(given).not.toContain("Budget!8:");
      expect(sheets[0]).toMatch(/^Rows without figures: Budget!9, Costs!8\. /);
      expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Budget!8"]);
      expect(await note.marks()).toEqual(CHECKED);
      for (const [from, to] of [
        ["£ thousands", "£ millions"],
        ["Row 8: Fuel excludes duty.", "Row 8: Fuel includes duty."],
        ["Domestic only", "Abroad only"],
      ] as const) {
        note.edit(from, to);
        expect(await note.marks()).toEqual(ALL_ASK);
        await note.check({ rows: FUEL_NOTE });
        expect(await note.marks()).toEqual(CHECKED);
      }
    }
    const figures = await workbookNote(mooringsBudget);
    figures.addRow("Fuel includes harbour dues.", [ADDED]);
    const rows = { "Budget!9": "all", "Budget!10": ["Budget!4"], "Costs!8": "all" };
    const { sheets } = await figures.check({ rows });
    const given = sheets.slice(1).join("\n");
    expect(given).toContain("Budget!10: Fuel includes harbour dues.\nRow 8: Fuel excludes duty.\n");
    expect(sheets[1]?.match(/Budget!8: .*/g)).toEqual(["Budget!8: Moorings | 2200"]);
    const checked = ["14000: supported", "2200: supported", "2200: supported", "14000: supported"];
    expect(await figures.marks()).toEqual(checked);
    for (const [from, to] of [
      ["Row 8: Fuel excludes duty.", "Row 8: Fuel includes duty."],
      ["Domestic only", "Abroad only"],
    ] as const) {
      figures.edit(from, to);
      expect(await figures.marks()).toEqual(
        checked.map((each) => each.replace("supported", "needs-recheck")),
      );
      await figures.check({ rows });
    }
  });

  // protects=a row added in the Note with a second paragraph in its first cell is read over both, as over a line break (#4021): its first line is shown as typed, the file's row 8 it reads like isn't answered for, and an edit to either paragraph asks every figure again; fails_when=the second paragraph is never given, or editing it leaves figures Supported
  test("a row added in the Note with a second paragraph in a cell is read over both", async () => {
    const note = await workbookNote(fuelBudget);
    note.addRow("Fuel", ["Row 8: Fuel excludes duty.\nDomestic only"], "paragraphs");
    const { sheets, replies } = await note.check({ rows: FUEL_NOTE });
    const given = sheets.slice(1).join("\n");
    expect(given).toContain("Budget!4: Fuel | 2200\nRow 8: Fuel excludes duty.\nDomestic only\n");
    expect(given).not.toContain("Budget!8:");
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Budget!8"]);
    expect(await note.marks()).toEqual(CHECKED);
    for (const [from, to] of [
      ["£ thousands", "£ millions"],
      ["Row 8: Fuel excludes duty.", "Row 8: Fuel includes duty."],
      ["Domestic only", "Abroad only"],
    ] as const) {
      note.edit(from, to);
      expect(await note.marks()).toEqual(ALL_ASK);
      await note.check({ rows: FUEL_NOTE });
      expect(await note.marks()).toEqual(CHECKED);
    }
  });

  // protects=a cell found nothing to check keeps its skip by the same record as a figure, so a row added in the Note asks it again too; fails_when=only the added row's cells are asked after a row is added in the Note
  test("a cell with nothing to check is asked again when a row is added in the Note", async () => {
    const note = await workbookNote();
    const first = await note.check({ rows: NARROWED });
    note.addRow("Figures are budgets.", ["Note", "In £ millions."]);
    const again = await note.check({ rows: NARROWED });
    expect(again.asked).toEqual(
      expect.arrayContaining(first.asked.filter((asked) => asked.includes("!"))),
    );
  });
});

describe('"all" and a malformed rows, read as every figure (#3986)', () => {
  /** A cover sheet with the workbook's unit line and no figure; the figures on Budget. */
  const coverBudget = (book: WorkbookBuilder) => {
    book.sheet("Cover").text("A1", "Harbour budget").text("A3", "All amounts in £ thousands.");
    book
      .sheet("Budget")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("A2", "Rent")
      .number("B2", 14000)
      .text("A3", "Moorings")
      .number("B3", 2200)
      .text("A5", "Figures are budgets.");
  };

  // protects="all" on a row of a sheet with no figure, a cover's unit line, applies to every figure, and the line never shows such a row as "all"; fails_when=the cover's unit line applies to nothing, so editing it leaves the figures Supported, or the example puts it in the "all" slot
  test('"all" on a sheet without figures applies to every figure', async () => {
    const note = await workbookNote(coverBudget);
    const { sheets } = await note.check({ rows: { "Cover!3": "all", "Budget!5": ["Budget!3"] } });
    expect(await note.marks()).toEqual(["14000: supported", "2200: supported"]);
    note.edit("All amounts in £ thousands.", "All amounts in £ millions.");
    expect(await note.marks()).toEqual(["14000: needs-recheck", "2200: needs-recheck"]);
    expect(sheets[0]).toContain(
      'In report_check rows, give the figures each applies to: {"Budget!5": "all", "Sheet!9": ["Sheet!4", "Sheet!5"]}.',
    );
  });

  // protects=where no sheet with figures has a row without figures, the line shows only the shape of a list, never a row as "all"; fails_when=a cover's row is shown as "all"
  test('the line shows no row as "all" when none is on a sheet with figures', async () => {
    const note = await workbookNote((book) => {
      book.sheet("Cover").text("A1", "Harbour budget").text("A3", "All amounts in £ thousands.");
      book
        .sheet("Budget")
        .text("A1", "Item")
        .text("B1", "2026")
        .text("A2", "Rent")
        .number("B2", 14000);
    });
    const { sheets } = await note.check();
    expect(sheets[0]).toContain(
      'In report_check rows, give the figures each applies to: {"Sheet!9": ["Sheet!4", "Sheet!5"]}.',
    );
  });

  // protects=an answer for a row in any shape lands the report: what can't be read is said back as sent and the row counts for every figure; fails_when=a malformed answer refuses the whole report, so no mark lands
  test("an answer that can't be read lands the report, said back, and counts for every figure", async () => {
    const note = await workbookNote();
    let note6 = "Figures are budgets.";
    for (const [answer, said, advice] of [
      [null, "Inputs!6", "Give each row one answer"],
      [4, "Inputs!6", "Give each row one answer"],
      [true, "Inputs!6", "Give each row one answer"],
      [{ applies: "all" }, "Inputs!6", "Give each row one answer"],
      [[["Inputs!3"]], '["Inputs!3"]', "Name a figure by its row"],
      [["Inputs!3", null], "null", "Name a figure by its row"],
    ] as const) {
      const { replies } = await note.check({
        rows: { "Inputs!5": "all", "Inputs!6": answer, "Costs!4": "all" },
      });
      expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual([said]);
      expect(String(replies[0]?.next)).toContain(`Not read in rows: ${said}. ${advice}`);
      expect(await note.marks()).toEqual(CHECKED);
      const edited = `${note6.slice(0, -1)}, again.`;
      note.edit(note6, edited);
      note6 = edited;
      expect(await note.marks()).toEqual(ALL_ASK);
    }
  });

  // protects=one row answered under two or more spellings narrows nothing: it applies to every figure and every spelling is said back, whichever comes first; fails_when=the last spelling wins, so a figure the other one named stays Supported after the row changes, and the reply is silent
  test("a row answered under two spellings applies to every figure, and is said back", async () => {
    for (const rows of [
      { "Cover!3": ["Budget!2"], "'Cover'!3": ["Budget!3"] },
      { "Cover!3": "all", "cover!3": ["Budget!3"] },
      { "cover!3": ["Budget!3"], "Cover!3": "all" },
      { "Cover!3": ["Budget!2"], " Cover ! 3 ": ["Budget!3"] },
      { "Cover!3": ["Budget!3"], "'Cover'!3": ["Budget!3"], "COVER!3": ["Budget!2"] },
    ]) {
      const note = await workbookNote(coverBudget);
      const { replies } = await note.check({ rows });
      const keys = Object.keys(rows);
      expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(keys);
      expect(String(replies[0]?.next)).toContain(
        `Not read in rows: ${keys.join(", ")}. Give each row one answer,`,
      );
      expect(await note.marks()).toEqual(["14000: supported", "2200: supported"]);
      note.edit("All amounts in £ thousands.", "All amounts in £ millions.");
      expect(await note.marks()).toEqual(["14000: needs-recheck", "2200: needs-recheck"]);
    }
  });

  // protects=rows that is no object at all lands the report, is said back in plain words, and every row without figures counts for every figure; fails_when=the report is refused, or the reply is silent about rows
  test("rows that is no object lands the report and is said back", async () => {
    const note = await workbookNote();
    let vat = "Costs exclude VAT.";
    for (const [rows, said] of [
      ["all", '"all"'],
      [[{ "Inputs!5": "all" }], '[{"Inputs!5":"all"}]'],
    ] as const) {
      const { replies } = await note.check({ rows });
      expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual([said]);
      expect(String(replies[0]?.next)).toContain(
        "rows wasn’t read: send an object that gives each row the line above sheets lists “all” or the figures it applies to.",
      );
      expect(await note.marks()).toEqual(CHECKED);
      const edited = `${vat.slice(0, -1)}, again.`;
      note.edit(vat, edited);
      vat = edited;
      expect(await note.marks()).toEqual(ALL_ASK);
    }
  });
});

describe("a figure's row as the agent is given it (#3986)", () => {
  // protects=the agent is given a figure's row by the name sheets and rows use, while the row its record keeps, its whole-sheet record and its record of the rows it was read by stay byte for byte as they were; fails_when=the agent must turn "Row 4" into "Budget!4", or naming the row anew changes what marks keep
  test("names the row as sheets do, and keeps the records as they were", async () => {
    const note = await workbookNote(fuelBudget);
    const { rowTexts } = await note.check({
      rows: { "Budget!8": "all", "Budget!9": ["Budget!4"], "Costs!8": "all" },
    });
    expect(rowTexts.get("Budget!B4")).toBe("Budget!4: Item: Fuel | 2026: 2200");
    expect(rowTexts.get("Costs!B2")).toBe("Costs!2: Item: Rent | 2026: 14000");
    expect(note.stored().map(({ judgedWith, judgedRows }) => ({ judgedWith, judgedRows }))).toEqual(
      FUEL_RECORDS,
    );
  });
});

describe("a figure's record of the rows it was read by, as marks keep it", () => {
  const RAW = {
    id: "check-1",
    request: "request-1",
    action: "check-against-documents",
    state: "supported",
    text: "2200",
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-01T10:00:00.000Z",
    judgedWith: "a-fingerprint",
    judgedRows: "a-digest\nInputs!5",
  };

  // protects=a build before #3986 reads a figure's file record as it always did, so it still asks a new check on any edit of the sheet; fails_when=the file record is kept as an object those builds drop
  test("keeps the file's record the plain string builds before it read, and the rows beside it", () => {
    const check = readClaimCheck(RAW);
    if (!check) throw new Error("The mark wasn't read.");
    expect(check.judgedWith).toEqual({ file: "a-fingerprint", rows: "a-digest\nInputs!5" });
    const kept = storedCheck(check);
    expect(kept.judgedWith).toBe("a-fingerprint");
    expect(kept.judgedRows).toBe("a-digest\nInputs!5");
  });

  // protects=marks in Users' Notes keep this record, so what goes into it stays as it is; fails_when=the digest's inputs or their order change
  test("is the digest of the claim, its row, each row that applies, the rows that frame and the lines no report names", () => {
    const sheetRows = new Map([["Inputs!5", "Row 5: Units | £ thousands"]]);
    const item = {
      claim: "Inputs!B3: Moorings, 2026: 2200",
      rowText: "Inputs\nRow 3: Item: Moorings | 2026: 2200",
    };
    const kinds = {
      withoutFigures: ["Inputs!5", "Inputs!6"],
      framingEveryFigure: ["Inputs!1"],
      withFigures: ["Inputs!2", "Inputs!3"],
      figureCells: ["Inputs!B2", "Inputs!B3"],
      unnamed: ['Sheet "Inputs" (A1:B6):', "Note | In £ millions."],
      asTyped: ["Row 5: Units | £ millions"],
    };
    expect(workbookReadBy(item, ["Inputs!5"], sheetRows, kinds)).toBe("ko4sxqtofw\nInputs!5");
  });
});

describe("A cell's paragraphs after its first, read as further lines of it (#4021)", () => {
  /**
   * What one check after a line is added shows: the sheets, what it asks of, the marks, and how
   * many lines are not checked, as the check's reply and the Note's page count them.
   */
  const afterAdding = async (
    lines: "break" | "paragraph" | "list" | "under a list",
    rows?: unknown,
  ) => {
    const note = await workbookNote(fuelBudget);
    if (lines === "under a list") {
      note.listFirst("2200");
      note.listFirst("Fuel includes harbour dues.");
    }
    await note.check({ rows });
    const adding = lines === "under a list" ? "paragraph" : lines;
    note.addLine("2200", "(estimate)", adding);
    note.addLine("Fuel includes harbour dues.", "300 domestic berths", adding);
    const added = await note.marks();
    const { sheets, asked, replies } = await note.check({ rows });
    const counts = replies.at(-1)?.counts as { notChecked?: number } | undefined;
    return {
      note,
      added,
      sheets,
      asked,
      marks: await note.marks(),
      notChecked: [counts?.notChecked ?? 0, await note.pageNotChecked()],
    };
  };

  // protects=a paragraph or a list the User adds under a figure or a note is in the sheets the check is given, under its row, is a line the check is asked of by its cell, and asks again what its row frames, exactly as a line break does, with rows answered and without, and the same when the cell's first paragraph was made a list; fails_when=the added line is never given and the figure stays Supported, the page counts it Not checked while the check never asks it, or a cell whose first paragraph is a list loses its address
  test("a paragraph or a list added in a cell is given and asks again, as a line break is", async () => {
    const fuelOnly = ["14000: supported", "2200: needs-recheck", "14000: supported"];
    for (const rows of [FUEL_NOTE, undefined]) {
      const { note: broken, ...asBroken } = await afterAdding("break", rows);
      expect(asBroken.added).toEqual(ALL_ASK);
      const given = asBroken.sheets.slice(1).join("\n");
      expect(given).toContain("\nBudget!4: Fuel | 2200\n(estimate)\n");
      expect(given).toContain("\nBudget!9: Fuel includes harbour dues.\n300 domestic berths");
      expect(asBroken.asked.filter((each) => each === "Budget!B4" || each === "Budget!A9")).toEqual(
        ["Budget!B4", "Budget!B4", "Budget!A9", "Budget!A9"],
      );
      expect(asBroken.marks).toEqual(CHECKED);
      expect(asBroken.notChecked).toEqual([0, 0]);
      for (const lines of ["paragraph", "list", "under a list"] as const) {
        const { note, ...seen } = await afterAdding(lines, rows);
        expect(seen, lines).toEqual(asBroken);
        for (const [from, to, asks] of [
          ["300 domestic berths", "400 domestic berths", ALL_ASK],
          ["(estimate)", "(final)", rows ? ALL_ASK : fuelOnly],
        ] as const) {
          note.edit(from, to);
          expect(await note.marks(), `${lines}: ${from}`).toEqual(asks);
          await note.check({ rows });
          expect(await note.marks()).toEqual(CHECKED);
          note.edit(to, from);
          await note.check({ rows });
        }
      }
      for (const [from, to, asks] of [
        ["300 domestic berths", "400 domestic berths", ALL_ASK],
        ["(estimate)", "(final)", rows ? ALL_ASK : fuelOnly],
      ] as const) {
        broken.edit(from, to);
        expect(await broken.marks(), `break: ${from}`).toEqual(asks);
        await broken.check({ rows });
        broken.edit(to, from);
        await broken.check({ rows });
      }
    }
  });

  // protects=whether a cell holds a figure is read from its first paragraph, so "2200" over "(estimate)" stays a figure judged as "2200", in a number cell of the file and in a text cell the User typed it in, whose row then holds a figure; fails_when=the cell's later lines make it text, so the User's 2200 is no figure and its row is given as one without figures
  test('"2200" over "(estimate)" is a figure, in a number cell of the file and in one the User typed', async () => {
    const note = await workbookNote(fuelBudget);
    note.addLine("£ thousands", "(estimate)", "paragraph");
    note.edit("£ thousands", "2200");
    note.addLine("2200", "(estimate)", "paragraph");
    const { sheets, drawn } = await note.check();
    expect(sheets[0]).toMatch(/^Rows without figures: Budget!9, Costs!8\. /);
    expect(sheets[1]).toContain(
      "\nBudget!4: Fuel | 2200\n(estimate)\nBudget!8: Units | 2200\n(estimate)\n",
    );
    expect(drawn).toEqual(["Budget!B2", "Budget!B4", "Budget!B8", "Costs!B2"]);
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: supported",
      "2200: supported",
      "14000: supported",
    ]);
  });

  // protects=the core and the editor read a workbook's tables alike over cells with several paragraphs, an empty one between two others, a list, a first paragraph made a list, a picture and a merged cell among them, so the page counts what the check asks, and a cell keeps its words and address; fails_when=one reader takes a cell's later lines and the other doesn't, an empty paragraph adds a line, or a cell whose first paragraph is a list loses its address
  test("the core and the editor read the same tables", async () => {
    const note = await workbookNote(fuelBudget);
    note.addLine("2200", "(estimate)", "paragraph");
    note.addLine("2200", "  ", "paragraph");
    note.listFirst("14000");
    note.addLine("14000", "", "paragraph");
    note.addLine("14000", " ", "paragraph", true);
    note.addLine("Fuel includes harbour dues.", "Domestic only", "list");
    note.addLine("2026", "(budget)", "paragraph");
    note.addRow("Fuel", ["Moorings", "2200\n(estimate)"], "paragraphs");
    note.client.doc.transact(() => {
      const cellOf = (words: string) => {
        const cell = [...elementsOf(note.client.blocks)].find(
          (each) => each.nodeName === "paragraph" && each.toString().includes(`>${words}<`),
        )?.parent;
        if (!(cell instanceof Y.XmlElement)) throw new Error(`No cell reads "${words}".`);
        return cell;
      };
      const picture = new Y.XmlElement("image");
      picture.setAttribute("src", "data:image/png;base64,AA==");
      const pasted = new Y.XmlElement("paragraph");
      pasted.setAttribute(BLOCK_ID_ATTRIBUTE, "line-picture");
      pasted.insert(0, [picture]);
      cellOf("£ thousands").insert(1, [pasted]);
      const merged = cellOf("Fuel includes harbour dues.");
      const row = merged.parent;
      if (!(row instanceof Y.XmlElement)) throw new Error("The note has no row.");
      merged.setAttribute("colspan", 2);
      row.delete(row.toArray().indexOf(merged) + 1, 1);
    });
    await note.client.settled();
    const verification = verificationOf(note.client.doc);
    if (!verification?.workbook) throw new Error("The Note isn't a workbook's.");
    const core = standing.workbookTablesFromBlocks(note.client.blocks, verification);
    const editor = workbookTablesFromDoc(
      readMind(note.client),
      verification,
      verification.workbook,
    );
    // Only the core reads the page a table follows (`sheetPage` of the table), as on main.
    expect(editor).toEqual(core.map(({ sheetPage: _, ...table }) => table));
    const cells = core.flatMap((table) => table.rows.flatMap((row) => row.cells));
    const fuel = cells.find((cell) => cell.text === "2200\n(estimate)" && cell.cellRef);
    expect(fuel).toMatchObject({ head: "2200", cellRef: "Budget!B4" });
    expect(fuel?.sentences.map((each) => each.text)).toEqual(["2200", "(estimate)"]);
    const note9 = cells.find((cell) => cell.cellRef === "Budget!A9");
    expect(note9?.text).toBe("Fuel includes harbour dues.\nDomestic only");
    expect(note9?.sentences.map((each) => each.text)).toEqual([
      "Fuel includes harbour dues.",
      "Domestic only",
    ]);
    expect(cells.find((cell) => cell.cellRef === "Budget!B8")?.text).toBe("£ thousands\n\ufffc");
    expect(cells.find((cell) => cell.cellRef === "Budget!B2")).not.toHaveProperty("head");
    expect(cells.find((cell) => cell.cellRef === "Budget!B2")?.text).toBe("14000");
    expect(core[0]?.headings).toEqual(["Item", "2026\n(budget)"]);
  });

  // protects=an empty paragraph, or one of spaces alone, adds no line wherever it stands in the cell, so the figure stays Supported; a further line in a unit row or a column heading frames every figure, as a line break there does; fails_when=an empty paragraph asks a check again, or a unit or heading line added in a paragraph of its own leaves figures Supported
  test("an empty paragraph adds nothing; one in a unit row or a heading asks every figure", async () => {
    const note = await workbookNote(fuelBudget);
    note.addLine("2200", "(estimate)", "paragraph");
    await note.check({ rows: FUEL_NOTE });
    expect(await note.marks()).toEqual(CHECKED);
    for (const [words, above] of [
      ["", false],
      ["   ", false],
      [" ", true],
      ["  ", true],
    ] as const) {
      note.addLine("2200", words, "paragraph", above);
      expect(await note.marks(), `"${words}"${above ? " above" : ""}`).toEqual(CHECKED);
    }
    note.addLine("£ thousands", "(nominal)", "paragraph");
    expect(await note.marks()).toEqual(ALL_ASK);
    const { sheets } = await note.check({ rows: FUEL_NOTE });
    expect(sheets.slice(1).join("\n")).toContain("\nBudget!8: Units | £ thousands\n(nominal)\n");
    expect(await note.marks()).toEqual(CHECKED);
    note.addLine("2026", "(budget)", "paragraph");
    expect(await note.marks()).toEqual(ALL_ASK);
  });
});
