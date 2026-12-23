import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { isVerifiedBlock, verificationOf } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

/**
 * A workbook's row label is no item of its check (#3506): the text cell that labels a row of
 * figures is read inside each figure's claim, never asked or marked of its own, unless it would
 * count in a prose table (it holds a figure, or it is three words or more).
 */

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const RENT = "Rent for 2026 is 14000.";
const MOORINGS = "Moorings for 2026 cost 2200.";

interface Given {
  task?: string;
  sentences?: { n: number; text: string; cell?: string; row?: string; column?: string }[];
  checked?: { supported: number; needLook: number; notChecked: number; canBeCited: number };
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

  /** The marks the page draws in the checked file's own cells. */
  const read = async () => {
    await client.settled();
    const documents = await core.listDocuments();
    const { lines } = await core.judgedWithNow(mindId);
    const verification = verificationOf(client.doc);
    if (!verification) throw new Error("The check reads no file.");
    const root = readMind(client);
    const { claims } = claimsOf(root, {
      footing: "not-yet-known",
      versions: new Map(documents.map((each) => [each.id, each.contentHash])),
      folderId: coast.id,
      scope: null,
      judgedNow: new Map(Object.entries(lines)),
      workbook: verification.workbook ?? null,
    });
    const drawn = claims.filter((claim) => {
      const id: unknown = root.resolve(claim.from).parent.attrs.id;
      return typeof id === "string" && isVerifiedBlock(client.doc, verification, id);
    });
    return { drawn: drawn.map((claim) => claim.sentence.text.trim()) };
  };

  return { given, check, read };
}

describe("A workbook's row label, no item of its check (#3506)", () => {
  // protects=a label of a figure row is not asked, a label with a figure or of three words or more is, as in a prose table, and the label is the row's first text cell wherever it sits; fails_when=a one- or two-word label is asked, or a label that would count in a prose table is dropped
  test("the agent is asked a row's label only where a prose table would count it", async () => {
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
      // "Total" labels a formula, worked out again and no item: a label is none beside it either.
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
    expect((await note.read()).drawn).toHaveLength(6);
  });
});

describe("A sheet with a title over its headings", () => {
  test("its figures are given under their own headings, not under the title", async () => {
    const note = await workbookNote((book) => {
      book
        .sheet("汇总")
        .text("A1", "2026年第三季度经营汇总")
        .text("C2", "单位：万元")
        .text("A3", "项目")
        .text("B3", "本期")
        .text("C3", "上年同期")
        .text("A4", "收入")
        .number("B4", 48650)
        .number("C4", 43210);
      book.sheet("List").text("A1", "Harbour works").text("A2", "Rent paid in advance");
    });
    const items = ((await note.given()).sentences ?? []).flatMap(({ cell, row, column }) =>
      cell ? [[cell, row ?? null, column ?? null]] : [],
    );
    expect(items).toEqual([
      ["汇总!A1", null, null],
      ["汇总!C2", null, null],
      ["汇总!B4", "收入", "本期"],
      ["汇总!C4", "收入", "上年同期"],
      ["List!A2", null, "Harbour works"],
    ]);
  });
});
