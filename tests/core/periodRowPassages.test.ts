/**
 * The workbook's row of the period a sentence gives a figure for (#5038): its search finds
 * Documents that share more of its words, and a run then calls the sentence supported without a
 * word of the row that says otherwise.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { xlsxOf } from "../helpers/office";
import { runOwnCheckPassages } from "../helpers/ownCheckPassages";

type Cell = string | number;
const workbook = (name: string, sheet: string, rows: Cell[][]) => ({
  name,
  content: xlsxOf([{ name: sheet, rows }]),
});

const filler = (words: string) =>
  Array.from({ length: 30 }, (_, at) => `${words} ${at} goes on through the year.`).join("\n\n");

/** Three Documents that share more words with each English sentence than any workbook does. */
const PROSE = [
  {
    name: "Staffing note.md",
    content:
      "# Fernway staffing\n\nFernway employed 146 people in March 2026, after the winter hiring round.\n",
  },
  {
    name: "Annual report.md",
    content: `# Fernway annual report\n\nFernway employed 128 people in December 2025.\n\n${filler("Fernway people note")}`,
  },
  {
    name: "Meeting.md",
    content:
      "Jo: how many people has Fernway employed since March?\n\nSam: people keep asking, we said 2026 is the year Fernway grows.\n",
  },
];

async function givenFrom(
  docs: readonly { name: string; content: string | Uint8Array }[],
  sentences: readonly string[],
) {
  const { bySentence } = await runOwnCheckPassages(docs, sentences);
  const plain = (text: string) => text.replace(/\[:[^\]]*\] /g, "");
  return bySentence.map(({ passages }) =>
    passages.map(({ document, text }) => ({ document, text: plain(text) })),
  );
}

describe("the workbook's row of a sentence's period", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a sentence with a figure and a month is given the row of that month under its headings beside what its search picked, however the workbook writes the month (#5038); fails_when=the row isn't given, another month's comes with it, or it takes the place of a line given before
  it.each([
    ["Mar 2026", "Feb 2026"],
    ["Mar-26", "Feb-26"],
    ["03/2026", "02/2026"],
    ["2026-03", "2026-02"],
  ])(
    "gives the row of %s",
    async (march, february) => {
      const staff = workbook("HR workbook.xlsx", "Headcount", [
        ["Month", "Employees", "Leavers"],
        [february, 150, 1],
        [march, 151, 2],
      ]);
      const [given] = await givenFrom(
        [...PROSE, staff],
        ["Fernway employed 146 people in March 2026."],
      );
      expect(given?.slice(0, -1).map(({ document }) => document)).toEqual(
        expect.arrayContaining(["Staffing note"]),
      );
      expect(given?.at(-1)?.document).toBe("HR workbook");
      expect(given?.at(-1)?.text).toContain("Employees");
      expect(given?.at(-1)?.text).toMatch(/\b151\b/);
      expect(given?.at(-1)?.text).not.toMatch(/\b150\b/);
    },
    60_000,
  );

  // protects=a workbook is given only for a period it has under a heading about what the sentence is about (#5038); fails_when=a sentence is given the row of another month, of the same month in a workbook about something else, or of a day that stands for no month
  it("gives no row of another month, another subject or a list of days", async () => {
    const staff = workbook("HR workbook.xlsx", "Headcount", [
      ["Month", "Employees"],
      ["Feb 2026", 150],
      ["Apr 2026", 152],
    ]);
    const parking = workbook("Parking.xlsx", "Parking", [
      ["Month", "Permits"],
      ["Feb 2026", 31],
      ["Mar 2026", 33],
    ]);
    const shifts = workbook("Shifts.xlsx", "Shifts", [
      ["Date", "Employees on site"],
      ["2026-03-01", 61],
      ["2026-03-02", 64],
      ["2026-03-03", 66],
    ]);
    const [given] = await givenFrom(
      [...PROSE, staff, parking, shifts],
      ["Fernway employed 146 people in March 2026."],
    );
    expect(given?.map(({ document }) => document)).toContain("Staffing note");
    const sheets = given?.filter(({ document }) => /HR|Parking|Shifts/.test(document));
    expect(sheets).toEqual([]);
  }, 60_000);

  // protects=the row is found where the periods are the headings, and in each workbook that has one (#5038); fails_when=only a table with its months down the side is read, or one workbook hides another
  it("reads periods across the top, and each workbook that answers", async () => {
    const wide = workbook("Plan.xlsx", "Plan", [
      ["Item", "Jan 2026", "Feb 2026", "Mar 2026"],
      ["Employees", 149, 150, 153],
      ["Vans", 40, 41, 42],
    ]);
    const staff = workbook("HR workbook.xlsx", "Headcount", [
      ["Month", "Employees"],
      ["Feb 2026", 150],
      ["Mar 2026", 151],
    ]);
    const [given] = await givenFrom(
      [...PROSE, wide, staff],
      ["Fernway employed 146 people in March 2026."],
    );
    const of = (name: string) => given?.find(({ document }) => document === name)?.text;
    expect(of("Plan")).toMatch(/Employees.*153/s);
    expect(of("Plan")).not.toContain("Vans");
    expect(of("HR workbook")).toMatch(/\b151\b/);
  }, 60_000);

  // protects=a workbook where many rows answer alike is left to the search, which a list of sales would fill (#5038); fails_when=a sentence is given a few of many equal rows as if they were the month's figure
  it("leaves out a list with many rows of the month", async () => {
    const sales = workbook("Orders.xlsx", "Orders", [
      ["Month", "Employees served", "Van"],
      ...Array.from({ length: 12 }, (_, at): Cell[] => ["Mar 2026", 20 + at, `V${at}`]),
    ]);
    const [given] = await givenFrom(
      [...PROSE, sales],
      ["Fernway employed 146 people in March 2026."],
    );
    expect(given?.map(({ document }) => document)).not.toContain("Orders");
  }, 60_000);

  // protects=a Chinese sentence gets the row of its month, written the Chinese way or not (#5038); fails_when=a month in Chinese isn't told from another, or only a workbook that writes it alike is found
  it.each(["2026年3月", "3月", "2026-03"])(
    "gives the Chinese row of %s",
    async (march) => {
      const other = march.replace(/0?3(月?)$/, (_, end) => (end ? "2月" : "02"));
      const staff = workbook("人事台账.xlsx", "2026年在职人数", [
        ["月份", "在职人数", "离职"],
        [other, 150, 1],
        [march, 151, 2],
      ]);
      const prose = ["人员说明", "年度报告", "会议记录"].map((name, at) => ({
        name: `${name}.md`,
        content: `# 枫威公司${name}\n\n枫威公司2026年3月在职员工为${146 - at}人，在职员工人数继续增加。\n`,
      }));
      const [given] = await givenFrom([...prose, staff], ["枫威公司2026年3月在职人数为146人。"]);
      const rows = given?.filter(({ document }) => document === "人事台账") ?? [];
      expect(rows.map(({ text }) => text).join("\n")).toMatch(/在职人数.*151/s);
    },
    60_000,
  );

  // protects=a count that looks like a year, in the sentence or the sheet, doesn't cost the sentence its month's row (#5038); fails_when=2026 employees is taken for the year 2026, so the row is read as headings or another year's is given
  it.each([
    [
      "Fernway employed 2026 people in March 2026.",
      ["Month", "Employees"],
      ["Feb 2026", "Mar 2026"],
      PROSE,
    ],
    [
      "枫威公司2026年3月在职员工共2026人。",
      ["月份", "在职员工"],
      ["2026年2月", "2026年3月"],
      ["人员说明", "年度报告", "会议记录"].map((name) => ({
        name: `${name}.md`,
        content: `# 枫威公司${name}\n\n枫威公司2026年3月在职员工共1987人，在职员工人数继续增加。\n`,
      })),
    ],
  ])(
    "tells a count from a year: %s",
    async (sentence, headings, [february = "", march = ""], prose) => {
      const staff = workbook("HR workbook.xlsx", "Headcount", [
        headings,
        [february, 2025],
        [march, 2031],
      ]);
      const [given] = await givenFrom([...prose, staff], [sentence]);
      const rows = given?.filter(({ document }) => document === "HR workbook") ?? [];
      expect(rows.map(({ text }) => text).join("\n")).toContain(`${headings[1]}`);
      expect(rows.map(({ text }) => text).join("\n")).toMatch(/2031/);
      expect(rows.map(({ text }) => text).join("\n")).not.toMatch(/2025/);
    },
    60_000,
  );
});
