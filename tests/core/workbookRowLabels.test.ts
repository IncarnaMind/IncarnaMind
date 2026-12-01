import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  everySentence,
  markedSentences,
  markSentence,
} from "../../src/core/answers/checks/sentences";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import { verifyButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { framingKnown } from "../../src/renderer/src/homeNoteStates";
import {
  decodeHomeSnapshot,
  notCheckedOf,
  noteStateParts,
  readNoteState,
} from "../../src/renderer/src/noteState";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { mindCheckOf, writeMindCheck } from "../../src/shared/mindCheck";
import { isVerifiedBlock, verificationOf } from "../../src/shared/verification";
import { workbookSkipKey } from "../../src/shared/workbookTable";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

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
    .text("B11", "£ thousands");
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
  const { core, coast, writer, files } = await started();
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

  const given = async () =>
    structured<Given>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));

  /**
   * Checks the Note as the agent does, a result for every item: a figure Supported on its quote,
   * every other cell Supported on Rent's; a sheet's name nothing to check. `rows`, what each row
   * without figures applies to; `extra`, results for numbers the task doesn't hold. The last
   * report's reply.
   */
  const check = async ({
    rows,
    extra = () => [],
  }: {
    rows?: unknown;
    extra?: (task: Given) => Record<string, unknown>[];
  } = {}) => {
    let reply: Record<string, unknown> = {};
    for (;;) {
      const task = await given();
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

  return { core, client, given, check, edit, read };
}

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
    await note.check({ rows: { "Inputs!5": "all", "Inputs!6": "all", "Costs!4": "all" } });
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

  // protects=a mark an earlier check left on a row label is neither drawn nor counted anywhere from the first open, while it stays in the Note, and a label's old skip changes nothing; fails_when=the label's mark shows, the button, Home's row or the agent's record count it, or the mark is taken out of the Note
  test("a mark an earlier check left on a row label is neither drawn nor counted, and stays in the Note", async () => {
    const note = await workbookNote(harbourBudget);
    await note.check();
    const before = await note.read("en");

    const blocks = note.client.blocks;
    const [figure] = markedSentences(blocks);
    const label = everySentence(blocks).find((each) => each.text === "Rent");
    const moorings = everySentence(blocks).find((each) => each.text === "Moorings");
    if (!figure || !label || !moorings) throw new Error("The Note lost its cells.");
    const checked = mindCheckOf(note.client.doc);
    if (!checked) throw new Error("The Note holds no check.");
    note.client.doc.transact(() => {
      markSentence(label.element, label.from, label.to, {
        ...figure.check,
        id: "earlier-label-check",
        text: "Rent",
      });
      writeMindCheck(note.client.doc.getMap(MIND_SETTINGS_FIELD), {
        ...checked,
        skipped: [...checked.skipped, workbookSkipKey(moorings.blockId, 0, "earlier")],
      });
    });
    await note.client.settled();

    expect(markedSentences(blocks).map((each) => each.check.id)).toContain("earlier-label-check");
    for (const language of ["en", "zh-CN"] as const) {
      const now = await note.read(language);
      expect(now.drawn).not.toContain("Rent");
      if (language === "en") expect(now).toEqual(before);
      expect(now.button.title).toBe(words(language, "verify.checked", 6));
    }
    const { checked: told } = await note.given();
    expect(told).toBeDefined();
    if (told) expect(told.supported + told.canBeCited + told.needLook + told.notChecked).toBe(6);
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
