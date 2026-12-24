/**
 * What a check of a report that comes back every month hands the User's AI: each month's workbook
 * holds the same rows, so only the file's name or its folder tells one month's from another's.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing } from "../helpers/documents";
import {
  figuresOf,
  type MonthlyLanguage,
  monthlyReport,
  monthlyWord,
  monthlyWorkbook,
  monthName,
} from "../helpers/monthlyReports";
import { xlsxOf } from "../helpers/office";
import { called, mindIdOf, runner } from "../helpers/ownRunShared";
import { paragraph, wordFile } from "../helpers/word";

type Given = { document: string; folder?: string; text: string };

/** The Passages a check of `target` hands over with each sentence, `files` being a Linked folder. */
async function givenFor(files: Readonly<Record<string, Buffer>>, target: string) {
  const given = new Map<string, Given[]>();
  const own = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let page = (await called(agent, "check_mind_yourself", { mindId })).given;
    const passages = new Map<string, Given>();
    while (page.task && page.sentences?.length) {
      for (const { ref, ...passage } of page.passages ?? []) passages.set(ref, passage);
      for (const { text, row, passages: refs = [] } of page.sentences) {
        given.set(
          row ? `${row}: ${text}` : text,
          refs.flatMap((ref) => passages.get(ref) ?? []),
        );
      }
      const results = page.sentences.map(({ n }) => ({ n, verdict: "nothing to check" }));
      page = (await called(agent, "report_check", { mindId, task: page.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  const root = await createSourceFolder();
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  const { bound } = await core.addLinkedFolder(root);
  await core.reconcileDocuments();
  const documents = await core.listDocuments();
  await waitForProcessing(
    core,
    documents.map(({ id }) => id),
  );
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: bound ? [bound.folder.id] : [],
    propose: false,
  });
  const ended = new Promise<OwnAiCheckEnd>((resolve) => core.on("agents.ownCheck", resolve));
  const checked = documents.find(({ path }) => path === join(root, target));
  const start = await core.checkItem({
    item: { kind: "file", documentId: checked?.id ?? "" },
  });
  expect(start.kind).toBe("own-ai");
  await ended;
  return given;
}

const names = {
  en: { sales: (m: number) => `Sales ${monthName("en", m)}.xlsx`, report: "Report November.docx" },
  "zh-CN": {
    sales: (m: number) => `销售数据 ${monthName("zh-CN", m)}.xlsx`,
    report: "月报 11月.docx",
  },
};
const books = (language: MonthlyLanguage, months: readonly number[]) =>
  Object.fromEntries(
    months.map((month) => [names[language].sales(month), monthlyWorkbook(language, month)]),
  );
const figure = (value: unknown) => String(value);
const documentsOf = (passages: readonly Given[] | undefined) =>
  passages?.map(({ document }) => document) ?? [];

describe("the sources of the period a report is for", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a figure left from last month comes with this month's row, among as many Passages as before; fails_when=a folder of monthly workbooks gives the row of other months alone, or one more Passage goes out
  it.each(["en", "zh-CN"] as const)(
    "gives a left figure this month's row among many months' (%s)",
    async (language) => {
      const [october, november] = [figuresOf(language, 10), figuresOf(language, 11)];
      const old = Number(october.regions[0]?.[1]).toLocaleString("en-US");
      const now = Number(november.regions[0]?.[1]).toLocaleString("en-US");
      const line = (value: string) =>
        language === "en" ? `Revenue in the North was ${value} euros.` : `华北区收入为${value}元。`;
      const report = monthlyWord(language, monthlyReport(language, 11), { [line(now)]: line(old) });
      const given = await givenFor(
        {
          ...books(language, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
          [names[language].report]: report,
        },
        names[language].report,
      );
      const passages = given.get(line(old));
      expect(passages).toHaveLength(3);
      const own = passages?.find(
        ({ document }) => `${document}.xlsx` === names[language].sales(11),
      );
      expect(own?.text).toContain(figure(november.regions[0]?.[1]));
      // The month the figure is from stays beside it.
      expect(
        documentsOf(passages).some((name) => `${name}.xlsx` !== names[language].sales(11)),
      ).toBe(true);
    },
    120_000,
  );

  // protects=a comparison comes with both its months, and a contract or a year's report keeps its place; fails_when=the month a sentence names is left out, or a source of no month gives way to one that shares fewer of its words
  it("gives a comparison both months and leaves a contract where it was", async () => {
    const agreement = wordFile({
      body: ["Supply agreement", "The buyer pays each invoice within 45 days of its date."]
        .map((line) => paragraph(line))
        .join(""),
    });
    const lines = [
      "Monthly report, November 2026",
      "Revenue in the North was 454,293 euros, up from 429,583 in March.",
      "We pay each invoice within 60 days of its date.",
    ];
    const given = await givenFor(
      {
        ...books("en", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
        "Supply agreement.docx": agreement,
        "Report.docx": wordFile({ body: lines.map((line) => paragraph(line)).join("") }),
      },
      "Report.docx",
    );
    expect(documentsOf(given.get(lines[1] ?? ""))).toEqual(
      expect.arrayContaining(["Sales November", "Sales March"]),
    );
    expect(documentsOf(given.get(lines[2] ?? ""))).toContain("Supply agreement");
  }, 120_000);

  // protects=a workbook of the report is judged against its own month, cell by cell; fails_when=a cell's Passages leave its month out, or name one month twice instead
  it("gives a cell of a monthly workbook its own month's row", async () => {
    const report = xlsxOf([
      {
        name: "Summary",
        rows: [
          ["Cost", "Amount (EUR)"],
          ["Freight", 66379],
          ["Rent", 69315],
        ],
      },
    ]);
    const given = await givenFor(
      { ...books("en", [6, 7, 8, 9, 10, 11]), "Report November.xlsx": report },
      "Report November.xlsx",
    );
    expect(documentsOf(given.get("Freight: 66379"))).toContain("Sales November");
    expect(documentsOf(given.get("Rent: 69315"))).toContain("Sales November");
  }, 120_000);

  // protects=two files of one name reach the AI told apart by their folder's name, never the path; fails_when=both are only "Sales", the path goes along, or a file whose name is its own carries its folder
  it("tells files of one name apart by their folder", async () => {
    const given = await givenFor(
      {
        "2026-10/Sales.xlsx": monthlyWorkbook("en", 10),
        "2026-11/Sales.xlsx": monthlyWorkbook("en", 11),
        "2026-11/Price list.xlsx": xlsxOf([
          {
            name: "Prices",
            rows: [
              ["Item", "Price (EUR)"],
              ["Freight per parcel", 7],
            ],
          },
        ]),
        "2026-11/Report.docx": wordFile({
          body: [
            "Freight cost 43,330 euros, down from 66,379 in October.",
            "Freight costs 7 euros per parcel.",
          ]
            .map((line) => paragraph(line))
            .join(""),
        }),
      },
      "2026-11/Report.docx",
    );
    const places = [...given.values()]
      .flat()
      .map(({ document, folder }) => `${document}|${folder ?? ""}`);
    expect([...new Set(places)].sort()).toEqual(["Price list|", "Sales|2026-10", "Sales|2026-11"]);
  }, 120_000);
});
