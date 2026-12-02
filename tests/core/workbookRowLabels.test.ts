import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  checkedSentences,
  everySentence,
  markedSentences,
  markSentence,
} from "../../src/core/answers/checks/sentences";
import { type ClaimCheckAttributes, EXPORT_FORMATS, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { verifyButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { framingKnown } from "../../src/renderer/src/homeNoteStates";
import {
  decodeHomeSnapshot,
  notCheckedOf,
  noteStateParts,
  readNoteState,
} from "../../src/renderer/src/noteState";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { countingCheckOf } from "../../src/shared/markKeys";
import { mindCheckOf, writeMindCheck } from "../../src/shared/mindCheck";
import { isVerifiedBlock, verificationOf, writeVerification } from "../../src/shared/verification";
import { workbookSkipKey } from "../../src/shared/workbookTable";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";

/**
 * A workbook's row label is no item of its Note's check (#3506): the text cell that labels a row
 * of figures is read inside each figure's claim, never asked, counted or marked of its own,
 * unless it would count in a prose table (it holds a figure, or it is three words or more). The
 * agent's items, the Check button's count and Home's row all read it so.
 */

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

type Language = "en" | "zh-CN";

const RENT = "Rent for 2026 is 14000.";
/** What the rows without figures each apply to in `harbourBudget`, as a model sends it. */
const ROWS = { "Inputs!5": "all", "Inputs!6": "all", "Costs!4": "all" };
/**
 * What main stored on the label "Rent" (Inputs!A2) of `harbourBudget` as its result was judged
 * with, checked with `ROWS`, when a label was an item of a check (before #3506).
 */
const MAIN_LABEL_JUDGED_WITH = { file: "24z25w4op96", rows: "1fb72xgukq\nInputs!5\nInputs!6" };
/** The check main stored on the label "Rent" (Inputs!A2), as it stored a text item's: `note`'s. */
const mainLabelCheck = (note: ClaimCheckAttributes): ClaimCheckAttributes => ({
  ...note,
  id: "earlier-label-check",
  text: "Rent",
  parts: note.parts?.map((part) => ({ ...part, span: { start: 0, end: 4 } })),
  judgedWith: MAIN_LABEL_JUDGED_WITH,
});
const MOORINGS = "Moorings for 2026 cost 2200.";

interface Given {
  task?: string;
  sentences?: { n: number; text: string; cell?: string; row?: string }[];
  checked?: { supported: number; needLook: number; notChecked: number; canBeCited: number };
}

function* elementsOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlElement> {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    yield child;
    yield* elementsOf(child);
  }
}

/** Rows of every kind a label can head, on two sheets, the second's labels set in from column A. */
function labelledBudget(book: WorkbookBuilder) {
  book
    .sheet("Budget")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A3", "Rent 5%")
    .number("B3", 700)
    .text("A4", "Rent rose after review")
    .number("B4", 15000)
    .text("A5", "Rent 2024")
    .number("B5", 14000)
    .text("A6", "租金")
    .number("B6", 1200)
    .text("A7", "营业额")
    .number("B7", 9000)
    .text("A8", "租金由董事会批准")
    .number("B8", 1260)
    .text("A9", "Total")
    .formula("B9", "SUM(B2:B8)", 55160)
    .text("A10", "Figures are budgets.")
    .text("A11", "Units")
    .text("B11", "£ thousands")
    .text("A12", "Rent. Paid in advance each quarter.")
    .number("B12", 3500);
  book
    .sheet("Offset")
    .text("A1", "Group")
    .text("B1", "Item")
    .text("C1", "Note")
    .text("D1", "2026")
    .text("B2", "Fuel")
    .number("D2", 2200)
    .text("A3", "Harbour")
    .text("B3", "Dues")
    .number("D3", 300);
}

/** Two sheets: a units row and a note under Rent and Moorings, and a VAT note under Rent. */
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

async function workbookNote(build: (book: WorkbookBuilder) => void) {
  const { core, coast, writer, files } = await started([], {
    adapters: { printer: fakePrinter().printer },
  });
  for (const provider of await core.listChatProviders()) await core.deleteChatProvider(provider.id);
  const agent = await connectLegacyAgent(writer.launch);
  const book = new WorkbookBuilder();
  build(book);
  const path = join(files, "Harbour budget.xlsx");
  await writeFile(path, book.xlsx());
  const { mindId } = structured<Handed>(await handOver(agent, { path, folderId: coast.id }));
  if (!mindId) throw new Error("The workbook made no Note.");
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
    const made = citations.find((each) => each.cite !== null)?.cite;
    if (!made) throw new Error(`No Citation for "${quote}".`);
    return made;
  };

  const given = async (again = false) =>
    structured<Given>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId, ...(again && { again }) },
      }),
    );

  /**
   * Checks the Note as the agent does, a result for every item: a figure Supported on its quote,
   * every other cell Supported on Rent's; a sheet's name nothing to check. `rows`, what each row
   * without figures applies to; `again`, every item judged again; `extra`, results for numbers
   * the task doesn't hold. The last report's reply.
   */
  const check = async ({
    rows,
    again = false,
    extra = () => [],
  }: {
    rows?: unknown;
    again?: boolean;
    extra?: (task: Given) => Record<string, unknown>[];
  } = {}) => {
    let reply: Record<string, unknown> = {};
    for (let first = true; ; first = false) {
      const task = await given(again && first);
      const sentences = task.sentences ?? [];
      if (!task.task || sentences.length === 0) break;
      const results: Record<string, unknown>[] = [];
      for (const { n, text, cell } of sentences) {
        if (!cell) results.push({ n, verdict: "nothing to check" });
        else
          results.push({
            n,
            verdict: "supported",
            cites: [await cite(text === "2200" ? MOORINGS : RENT)],
          });
      }
      reply = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [...results, ...extra(task)],
            ...(rows !== undefined && { rows }),
          },
        }),
      );
    }
    await client.settled();
    return reply;
  };

  /** Writes `to` over the cell that reads `from`, as the User types it. */
  const edit = (from: string, to: string) =>
    client.doc.transact(() => {
      const cell = [...elementsOf(client.blocks)].find(
        (each) => each.nodeName === "paragraph" && each.toString().includes(`>${from}<`),
      );
      const text = cell?.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error(`No cell reads "${from}".`);
      text.delete(0, text.length);
      text.insert(0, to);
    });

  /**
   * What each place says of the Note: the marks the page draws and the Check button counts, as
   * the open Note reads them; the button; and Home's row, as the Note is stored.
   */
  const read = async (language: Language) => {
    await client.settled();
    const documents = await core.listDocuments();
    const t = (key: MessageKey, params?: Record<string, string | number>) =>
      translate(language, key, params);
    const { lines } = await core.judgedWithNow(mindId);
    const open = readNoteState({
      doc: client.doc,
      cellFigures: [],
      footing: [],
      judged: lines,
      documents,
      keptCitationTexts: [],
      folderId: coast.id,
    });
    if (!open.state) throw new Error("The open Note has no state.");
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("The Note checks no file.");
    const root = readMind(client);
    const { claims } = claimsOf(root, {
      footing: "not-yet-known",
      versions: new Map(documents.map((each) => [each.id, each.contentHash])),
      folderId: coast.id,
      scope: null,
      judgedNow: new Map(Object.entries(lines)),
      workbook: verification.workbook ?? null,
    });
    // As the button counts them: the marks in the checked file's own blocks.
    const drawn = claims.filter((claim) => {
      const id: unknown = root.resolve(claim.from).parent.attrs.id;
      return typeof id === "string" && isVerifiedBlock(client.doc, verification, id);
    });
    const marked = drawn.length;
    const toCheck = verification.claims === null && marked === 0 ? open.health.toCheck.length : 0;
    const button = verifyButtonOf(
      {
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        state: open.state,
        toCheck,
        marked,
      },
      t,
      language,
    );
    if (!button) throw new Error("The Note has no Check button.");

    const [stored] = await core.readMindContents([mindId]);
    if (!stored || !framingKnown(stored)) throw new Error("Home can't read the Note yet.");
    const decoded = await decodeHomeSnapshot(stored, async () => {});
    try {
      const home = await decoded.read({
        documents,
        keptCitationTexts: [],
        library: null,
        folderId: coast.id,
      });
      if (!home.state) throw new Error("Home's row has no state.");
      return {
        drawn: drawn.map((claim) => claim.sentence.text.trim()),
        button: { words: button.words, count: button.count, title: button.title },
        notChecked: { button: notCheckedOf(open.state), home: notCheckedOf(home.state) },
        home: noteStateParts(home.state, t, language),
      };
    } finally {
      decoded.dispose();
    }
  };

  /**
   * What each export of the Note says of its checks, a Word file with comments as well. A source
   * pack holds the cited pages alone and says nothing of them.
   */
  const exported = async () => {
    const said: Record<string, unknown> = {};
    for (const format of EXPORT_FORMATS.filter((each) => each !== "source-pack"))
      said[format] = (await core.exportMind(mindId, { format })).sentenceChecks;
    said.comments = (
      await core.exportMind(mindId, { format: "docx", commentFailedChecks: true })
    ).sentenceChecks;
    return said;
  };

  return { core, client, given, check, edit, read, exported };
}

/**
 * The harbour budget checked, then main's mark on its label "Rent" (Inputs!A2), and a way to write
 * the Note's workbook record alone, no Block touched: only a record that names the cells reads the
 * Note cell by cell (#3920), and only then is the label no item.
 */
async function labelMarkedByMain() {
  const note = await workbookNote(harbourBudget);
  await note.check({ rows: ROWS });
  const before = await note.read("en");
  const exportedBefore = await note.exported();
  const blocks = note.client.blocks;
  const rent = everySentence(blocks).find((each) => each.text === "Rent");
  const vatNote = markedSentences(blocks).find((each) => each.check.text === "Costs exclude VAT.");
  const verification = verificationOf(note.client.doc);
  const workbook = verification?.workbook;
  if (!rent || !vatNote) throw new Error("The Note lost its cells.");
  if (!verification || !workbook?.cells) throw new Error("The Note isn't checked cell by cell.");
  note.client.doc.transact(() => {
    markSentence(rent.element, rent.from, rent.to, mainLabelCheck(vatNote.check));
  });
  await note.client.settled();

  const { cells, ...notCellByCell } = workbook;
  const settings = note.client.doc.getMap(MIND_SETTINGS_FIELD);
  const record = async (namesCells: boolean) => {
    writeVerification(settings, {
      ...verification,
      workbook: namesCells ? { ...notCellByCell, cells } : notCellByCell,
    });
    await note.client.settled();
  };
  /** Whether the two walks every reader of the Note's checks goes through read the label's mark. */
  const labelRead = () =>
    [markedSentences(blocks), checkedSentences(blocks)].map((marks) =>
      marks.some((each) => each.check.id === "earlier-label-check"),
    );
  /**
   * Read with a record that names no cells, no check reads as it was judged: each export says the
   * six items' checks and the label's, seven, need a re-check.
   */
  const exportsReadTheLabel = async () => {
    for (const said of Object.values(await note.exported()))
      expect(said).toMatchObject({ needsRecheck: 7 });
  };
  return { note, before, exportedBefore, record, labelRead, exportsReadTheLabel };
}

/** Whether `element` still holds the mark of the check `id`, read from its text as stored. */
const holdsMark = (element: Y.XmlElement, id: string): boolean =>
  element
    .toArray()
    .some(
      (child) =>
        child instanceof Y.XmlText &&
        (child.toDelta() as { attributes?: Record<string, unknown> }[]).some(
          (run) => readClaimCheck(countingCheckOf(run.attributes)?.attrs)?.id === id,
        ),
    );

const words = (language: Language, key: MessageKey, count: number) =>
  translate(language, key, { count: new Intl.NumberFormat(language).format(count) });

describe("A workbook's row label, no item of its Note's check (#3506)", () => {
  // protects=a label of a figure row is neither asked nor counted, a label with a figure or of three words or more is, as in a prose table, and the label is the row's first text cell wherever it sits; the agent's items and the button's count are the same; fails_when=a one- or two-word label is asked or counted, a label that would count in a prose table is dropped, or the button counts other than the agent is asked
  test("the agent is asked, and the button counts, a row's label only where a prose table would count it", async () => {
    const note = await workbookNote(labelledBudget);
    const items = ((await note.given()).sentences ?? []).map(({ cell, text, row }) => [
      cell ?? null,
      text,
      row ?? null,
    ]);
    expect(items).toEqual([
      [null, "Budget", null],
      // One word: Rent's figure carries it.
      ["Budget!B2", "14000", "Rent"],
      // A figure in the label: counted as in a prose table.
      ["Budget!A3", "Rent 5%", null],
      ["Budget!B3", "700", "Rent 5%"],
      // Three words or more.
      ["Budget!A4", "Rent rose after review", null],
      ["Budget!B4", "15000", "Rent rose after review"],
      // A year is no figure, in a prose table either.
      ["Budget!B5", "14000", "Rent 2024"],
      // Two Chinese characters, under the three a prose table counts.
      ["Budget!B6", "1200", "租金"],
      // Three Chinese characters count as three words in a prose table.
      ["Budget!A7", "营业额", null],
      ["Budget!B7", "9000", "营业额"],
      ["Budget!A8", "租金由董事会批准", null],
      ["Budget!B8", "1260", "租金由董事会批准"],
      // Its row's only number is the workbook's own working, no item: the label stays one.
      ["Budget!A9", "Total", null],
      ["Budget!A10", "Figures are budgets.", null],
      ["Budget!B11", "£ thousands", "Units"],
      // Each sentence of a label is read as its own: "Rent." only labels the row, the other counts.
      ["Budget!A12", "Paid in advance each quarter.", null],
      ["Budget!B12", "3500", "Rent. Paid in advance each quarter."],
      [null, "Offset", null],
      // The label is the row's first text cell, wherever it sits.
      ["Offset!D2", "2200", "Fuel"],
      ["Offset!B3", "Dues", "Harbour"],
      ["Offset!D3", "300", "Harbour"],
    ]);
    const cells = items.filter(([cell]) => cell !== null).length;
    for (const language of ["en", "zh-CN"] as const) {
      const { button } = await note.read(language);
      expect(button).toMatchObject({
        count: new Intl.NumberFormat(language).format(cells),
        title: words(language, "verify.check", cells),
      });
    }
  });

  // protects=with every item given a result the button says Check N before and Checked N after, the same N, and an edit to a note row brings back what it applies to as not checked, the same on the button and Home's row, in English and Chinese; fails_when=the counts before and after differ, or the button and Home's row count what isn't checked differently
  test("Check N becomes Checked N, and the button and Home's row agree after a note is edited", async () => {
    const note = await workbookNote(harbourBudget);
    const items = ((await note.given()).sentences ?? []).filter((each) => each.cell);
    expect(items.map((each) => each.cell)).toEqual([
      "Inputs!B2",
      "Inputs!B3",
      "Inputs!B5",
      "Inputs!A6",
      "Costs!B2",
      "Costs!A4",
    ]);
    for (const language of ["en", "zh-CN"] as const)
      expect((await note.read(language)).button.title).toBe(words(language, "verify.check", 6));

    // The units row and both notes each apply to the figures on their sheet.
    await note.check({ rows: ROWS });
    for (const language of ["en", "zh-CN"] as const) {
      const after = await note.read(language);
      expect(after.drawn).toHaveLength(6);
      expect(after.button.title).toBe(words(language, "verify.checked", 6));
      expect(after.notChecked).toEqual({ button: 0, home: 0 });
    }

    // The VAT note and the Rent figure it applies to.
    note.edit("Costs exclude VAT.", "Costs include VAT.");
    for (const language of ["en", "zh-CN"] as const) {
      const edited = await note.read(language);
      expect(edited.notChecked).toEqual({ button: 2, home: 2 });
      expect(edited.button.title).toContain(words(language, "verify.notChecked", 2));
      expect(edited.home.join(" · ")).toContain(new Intl.NumberFormat(language).format(2));
    }
  });

  // protects=a mark an earlier check left on a row label, as main stored one or copied from a figure, is read by nothing from the first open: not drawn, not counted on the button, Home's row or what the agent is told, and no export says it needs a re-check, nor after a check again; it stays in the Note, and a label's old skip changes nothing; fails_when=any of those reads the label's mark, or the mark is taken out of the Note
  test("a mark an earlier check left on a row label is read by nothing, and stays in the Note", async () => {
    const note = await workbookNote(harbourBudget);
    await note.check({ rows: ROWS });
    const before = await note.read("en");
    const exportedBefore = await note.exported();
    expect(exportedBefore.docx).toMatchObject({ contradicted: 0, unsupported: 0, needsRecheck: 0 });

    const blocks = note.client.blocks;
    const [inputsRent, costsRent] = everySentence(blocks).filter((each) => each.text === "Rent");
    const moorings = everySentence(blocks).find((each) => each.text === "Moorings");
    const marks = markedSentences(blocks);
    const [figure] = marks;
    const vatNote = marks.find((each) => each.check.text === "Costs exclude VAT.");
    if (!inputsRent || !costsRent || !moorings || !figure || !vatNote)
      throw new Error("The Note lost its cells.");
    const checked = mindCheckOf(note.client.doc);
    if (!checked) throw new Error("The Note holds no check.");
    note.client.doc.transact(() => {
      markSentence(
        inputsRent.element,
        inputsRent.from,
        inputsRent.to,
        mainLabelCheck(vatNote.check),
      );
      markSentence(costsRent.element, costsRent.from, costsRent.to, {
        ...figure.check,
        id: "copied-label-check",
        text: "Rent",
      });
      writeMindCheck(note.client.doc.getMap(MIND_SETTINGS_FIELD), {
        ...checked,
        skipped: [...checked.skipped, workbookSkipKey(moorings.blockId, 0, "earlier")],
      });
    });
    await note.client.settled();

    const unread = async () => {
      expect(holdsMark(inputsRent.element, "earlier-label-check")).toBe(true);
      expect(holdsMark(costsRent.element, "copied-label-check")).toBe(true);
      expect(markedSentences(blocks).map((each) => each.check.id)).not.toContain(
        "earlier-label-check",
      );
      for (const language of ["en", "zh-CN"] as const) {
        const now = await note.read(language);
        expect(now.drawn).not.toContain("Rent");
        if (language === "en") expect(now).toEqual(before);
        expect(now.button.title).toBe(words(language, "verify.checked", 6));
      }
      expect(await note.exported()).toEqual(exportedBefore);
    };
    await unread();
    const { checked: told } = await note.given();
    expect(told).toBeDefined();
    if (told) expect(told.supported + told.canBeCited + told.needLook + told.notChecked).toBe(6);

    await note.check({ rows: ROWS, again: true });
    await unread();
  });

  // protects=a workbook record written alone, with no Block touched, is read at once by every reader of the Note's checks: a label's old mark read while the record named no cells goes the moment it names them again, on the page, the button and in every export; fails_when=a reader keeps what it read under the earlier record until a Block changes
  test("a label's old mark goes as soon as the record names the cells again, with no cell touched", async () => {
    const { note, before, exportedBefore, record, labelRead, exportsReadTheLabel } =
      await labelMarkedByMain();
    await record(false);
    expect(labelRead()).toEqual([true, true]);
    await exportsReadTheLabel();

    await record(true);
    expect(labelRead()).toEqual([false, false]);
    expect(await note.read("en")).toEqual(before);
    expect(await note.exported()).toEqual(exportedBefore);
  });

  // protects=a workbook record that stops naming the cells, written alone, is read at once: a label's old mark read by nothing under the record that named them is read again, as any check's, on the page and in every export; fails_when=a reader keeps what it read under the earlier record until a Block changes
  test("a label's old mark comes back as soon as the record stops naming the cells", async () => {
    const { note, exportedBefore, record, labelRead, exportsReadTheLabel } =
      await labelMarkedByMain();
    expect(labelRead()).toEqual([false, false]);
    expect(await note.exported()).toEqual(exportedBefore);

    await record(false);
    expect(labelRead()).toEqual([true, true]);
    expect((await note.read("en")).drawn).toContain("Rent");
    await exportsReadTheLabel();
  });

  // protects=in a label cell of two sentences, a mark an earlier check left on the sentence that only labels its row is read by nothing, while the cell's other sentence keeps its own result, as the check's items read each sentence; fails_when=the label sentence's mark is drawn, counted or exported, or the other sentence's result is dropped with it
  test("in a label cell of two sentences, only the sentence that labels the row loses its old mark", async () => {
    const note = await workbookNote(labelledBudget);
    await note.check();
    const before = await note.read("en");
    expect(before.drawn).toContain("Paid in advance each quarter.");
    const exportedBefore = await note.exported();

    const blocks = note.client.blocks;
    const label = everySentence(blocks).find((each) => each.text.trim() === "Rent.");
    const [figure] = markedSentences(blocks);
    if (!label || !figure) throw new Error("The Note lost its cells.");
    note.client.doc.transact(() => {
      markSentence(label.element, label.from, label.to, {
        ...figure.check,
        id: "earlier-label-check",
        text: "Rent.",
      });
    });
    await note.client.settled();

    expect(holdsMark(label.element, "earlier-label-check")).toBe(true);
    expect(markedSentences(blocks).map((each) => each.check.id)).not.toContain(
      "earlier-label-check",
    );
    expect(await note.read("en")).toEqual(before);
    expect(await note.exported()).toEqual(exportedBefore);
  });

  // protects=an agent that still sends a result for a number its task doesn't hold, as a label's once was, has the rest land and is told that number isn't in the check, with no mark from it; fails_when=the report is refused whole or the extra number leaves a mark
  test("a result for a number the task doesn't hold lands nothing, and the rest of the report lands", async () => {
    const note = await workbookNote(harbourBudget);
    const sent: number[] = [];
    const reply = await note.check({
      extra: (task) => {
        const n = (task.sentences?.length ?? 0) + 1;
        sent.push(n);
        return [{ n, verdict: "nothing to check" }];
      },
    });
    expect(sent).toHaveLength(1);
    expect(reply.marked).toBe(6);
    expect(reply.next).toContain(
      translate("en", "agents.check.unknownSentence.one", { sentences: String(sent[0]) }),
    );
    expect((await note.read("en")).drawn).toHaveLength(6);
  });
});
