/** A form written as a table: what of it is asked about, and what its card says of the rest (#5137). */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { paragraph, table, wordFile } from "../helpers/word";

const FORM = {
  en: {
    facts:
      "Clients are told of a breach within 24 hours. We employ 146 people. We hold ISO 27001. Staff never work alone.",
    title: "Supplier questionnaire",
    head: ["No.", "Question", "Answer"],
    rows: [
      ["1", "Within how many hours do you tell clients of a breach?", "24"],
      ["2", "How many people do you employ?", "146"],
      ["3", "Do you hold ISO 27001?", "Yes"],
      ["4", "Do your staff work alone?", "No"],
      ["5", "If yes, say when", ""],
    ],
    prompt: "Choose an item.",
    ranks: {
      head: ["Rank", "Customer", "Revenue"],
      rows: [
        ["1", "Harbour Foods", "£4.2m"],
        ["2", "Alder Logistics", "£3.9m"],
        ["3", "Quay & Sons", "£2.1m"],
      ],
    },
  },
  "zh-CN": {
    facts: "发生泄露后24小时内通知客户。本公司有146名员工。持有 ISO 27001 证书。员工从不单独作业。",
    title: "供应商问卷",
    head: ["序号", "问题", "回答"],
    rows: [
      ["1", "发生泄露后多少小时内通知客户？", "24"],
      ["2", "贵公司有多少名员工？", "146"],
      ["3", "是否持有 ISO 27001 证书？", "是"],
      ["4", "员工是否单独作业？", "否"],
      ["5", "如是，请说明时间", ""],
    ],
    prompt: "选择一项。",
    ranks: {
      head: ["排名", "客户", "收入"],
      rows: [
        ["1", "海港食品", "420万元"],
        ["2", "赤杨物流", "390万元"],
        ["3", "码头父子", "210万元"],
      ],
    },
  },
} as const;

const cell = (type: string, text: string) => ({
  type,
  content: [
    {
      type: "paragraph",
      attrs: { id: randomUUID() },
      content: text ? [{ type: "text", text }] : [],
    },
  ],
});
const noteTable = (head: readonly string[], rows: readonly (readonly string[])[]) => ({
  type: "table",
  attrs: { id: randomUUID() },
  content: [
    { type: "tableRow", content: head.map((text) => cell("tableHeader", text)) },
    ...rows.map((row) => ({
      type: "tableRow",
      content: row.map((text) => cell("tableCell", text)),
    })),
  ],
});

describe.each(["en", "zh-CN"] as const)("a form written as a table, %s", (language) => {
  const { facts, title, head, rows, prompt, ranks } = FORM[language];
  const answers = rows.map(([, , answer]) => answer).filter(Boolean);
  const [, , , , [, followUp]] = rows;
  const line = (row: readonly string[]) => `| ${row.join(" | ")} |`;

  // protects=a form in a Note asks about its answers, each with its question, and about nothing that states nothing; fails_when=half of the results are on questions and row numbers, or an answer reaches the AI without its question
  test("in a Note, asks about the answers alone, and counts the rest nowhere", async () => {
    const { core, coast, press, asked } = await checkedFilesCore(facts, () => "own view");
    const mind = await core.createMind({ title: "Form", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [noteTable(head, rows), note(facts)]);
    await client.settled();
    const before = await countsOf(core, client, mind.id, coast.id);
    await press({ kind: "note", mindId: mind.id });

    const [first] = rows;
    expect(asked.given.find(({ text }) => text === "24")).toEqual({
      text: "24",
      row: first[1],
      column: head[2],
      headers: line(head),
      rowLine: line(first),
    });
    const inTable = asked.given.filter(({ rowLine }) => rowLine).map(({ text }) => text);
    // What to do in a follow-up asks nothing with a question mark, so it is still asked about.
    expect(inTable).toEqual([...answers, followUp]);

    const { state, health } = await countsOf(core, client, mind.id, coast.id);
    const lines = asked.sentences.length;
    expect(before.health.checkable).toBeLessThanOrEqual(lines);
    expect([health.checkable, health.ownViews.length]).toEqual([lines, lines]);
    expect([health.toCheck, health.unexamined]).toEqual([[], []]);
    expect(state).toMatchObject({ kind: "checked" });
    expect(health.blankAnswers?.map(({ words }) => words)).toEqual([followUp]);
    await core.close();
  }, 60_000);

  // protects=a first column that ranks its rows is a claim; fails_when="Top 10 customers" is passed over with 1 and 2 the wrong way round
  test("in a Note, still asks about a rank", async () => {
    const { core, coast, press, asked } = await checkedFilesCore(facts, () => "own view");
    const mind = await core.createMind({ title: "Ranks", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [noteTable(ranks.head, ranks.rows)]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    const expected = ranks.rows.flatMap(([rank, name, amount]) =>
      language === "en" ? [rank, amount] : [rank, name, amount],
    );
    expect(asked.sentences.toSorted()).toEqual(expected.toSorted());
    const { health } = await countsOf(core, client, mind.id, coast.id);
    expect(health.blankAnswers).toEqual([]);
    await core.close();
  }, 60_000);

  // protects=the same form as a workbook; fails_when=its questions are asked about one by one, or counted as not checked
  test("as a workbook, asks about the answers alone", async () => {
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Form");
    for (const [at, row] of [head, ...rows].entries())
      for (const [column, text] of row.entries())
        if (text !== "") sheet.text(`${"ABC"[column]}${at + 1}`, text);
    const { core, files, checked, asked } = await checkedFilesCore(facts, () => "own view");
    const { check, folderId } = await checked(
      await writeSourceFile(files, "Form.xlsx", book.xlsx()),
    );
    // The sheet's name is asked about as its heading.
    expect(asked.sentences).toEqual(["Form", ...answers, followUp]);
    const { state, health } = await countsOf(core, check, check.targetId, folderId);
    expect([health.checkable, health.ownViews.length]).toEqual([
      asked.sentences.length,
      asked.sentences.length,
    ]);
    expect(state).toMatchObject({ kind: "checked" });
    expect(health.blankAnswers?.map(({ words }) => words)).toEqual([followUp]);
    await core.close();
  }, 60_000);

  // protects=a form's row in a Word file is judged whole as before, and an answer nobody chose is named without a mark; fails_when=the card says "Check done" and no word of the drop-down left at "Choose an item."
  test("as a Word file, names an untouched drop-down and still ends the check as done", async () => {
    const drop = `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:dropDownList><w:listItem w:displayText="A" w:value="A"/></w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>${prompt}</w:t></w:r></w:sdtContent></w:sdt>`;
    const filled = rows.slice(0, 3);
    const [, , , [, unchosen]] = rows;
    const { core, files, checked, asked } = await checkedFilesCore(facts, () => "own view");
    const { check, folderId } = await checked(
      await writeSourceFile(
        files,
        "Form.docx",
        wordFile({
          body: `${paragraph(title, { style: "Title" })}${table([[...head], ...filled.map((row) => [...row]), ["4", unchosen, drop]])}`,
        }),
      ),
    );
    for (const [, question, answer] of filled)
      expect(asked.sentences.filter((text) => text.includes(question))).toEqual([
        expect.stringContaining(answer),
      ]);
    const { state, health } = await countsOf(core, check, check.targetId, folderId);
    expect(health.blankAnswers?.map(({ words }) => words)).toEqual([unchosen]);
    expect(state).toMatchObject({ kind: "checked" });
    await core.close();
  }, 60_000);
});
