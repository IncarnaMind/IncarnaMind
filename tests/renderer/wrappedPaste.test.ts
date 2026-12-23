import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { withoutWraps } from "../../src/renderer/src/editor/wrappedPaste";

const read = (name: string) =>
  withoutWraps(readFileSync(join(__dirname, "../fixtures/pasted", `${name}.txt`), "utf8")).split(
    "\n",
  );

test("a mail in plain text: its sentences are whole, its greeting, list and signature their own lines", () => {
  const lines = read("mail-plain-en");
  expect(lines).toContain(
    "Thank you for your question about the ferry. It carried 218,600 passengers in 2025, up 12% from the year before. The last boat leaves at 23:40.",
  );
  for (const own of [
    "Dear Ms Okafor,",
    "- a single ticket rose to EUR 4.20",
    "- children under 12 still travel free on every line",
    "Best regards,",
    "Jo Lindqvist",
    "Communications Manager",
    "On Mon, 15 Dec 2025 at 09:12, Ada Okafor wrote:",
  ])
    expect(lines).toContain(own);
  const zh = read("mail-plain-zh");
  expect(zh).toContain(
    "感谢您的来信。2025年渡轮共运送乘客218,600人次，比上一年增长12%。末班船23:40发船。",
  );
  for (const own of ["李女士，您好：", "此致", "敬礼", "林乔", "港务局 宣传经理"])
    expect(zh).toContain(own);
});

test("a page copied from a PDF viewer: its rows stay rows", () => {
  const lines = read("pdf-viewer-en");
  expect(lines[1]).toBe(
    "The harbour ferry carried 218,600 passengers in 2025, up 12% from the year before. The last boat leaves at 23:40, and a single ticket costs EUR 4.20 since March.",
  );
  expect(lines).toContain("2024 195,200 338");
  expect(lines).toContain("2025 218,600 341");
  expect(read("pdf-viewer-zh")).toContain(
    "2025年渡轮共运送乘客218,600人次，比上一年增长12%。末班船23:40发船，单程票自3月起为4.20欧元。",
  );
});

test.each([
  "14 Quay Street\nHarbour Town\nHT1 4AB\nUnited Kingdom",
  "港口路14号\n海港市\n邮编 100000",
  "The tide comes in at seven,\nthe tide goes out at one,\nand all the boats of Harbour Town\nlie waiting for the sun.",
  "床前明月光\n疑是地上霜\n举头望明月\n低头思故乡",
  "- name: build\n  run: make all\n  env: test",
  "- 港口资料\n  业主：市政府\n  长度：一千二百米",
  "2024\t195,200\t338\n2025\t218,600\t341",
  "export function total(rows: readonly Row[], width: number, names: string[]) {\n  return rows.reduce((sum, row) => sum + row.passengers * width, names.length)\n}",
])("%j keeps its lines", (text) => {
  expect(withoutWraps(text)).toBe(text);
});

test.each([
  [
    "Dear Ada,",
    "thank you for your question about the harbour ferry and how many people",
    "it carried in 2025.",
  ],
  [
    "李女士，",
    "感谢您的来信。渡轮去年共运送乘客二十一万八千六百人次，比上一年还要多",
    "百分之十二。",
  ],
])("the greeting %j stays on its own line", (greeting, first, second) => {
  const lines = withoutWraps([greeting, first, second].join("\n")).split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe(greeting);
});

test("an item's lines are joined however many they are", () => {
  expect(
    withoutWraps("- children under 12\n  still travel free\n  on every line\n- dogs travel free"),
  ).toBe("- children under 12 still travel free on every line\n- dogs travel free");
});

test("a quoted mail's lines are joined under their own sign", () => {
  const long = "How many people took the harbour ferry in 2025, and on how many";
  expect(
    withoutWraps(`> ${long}\n> days did it run? I heard it was fewer than the year before that.`),
  ).toBe(`> ${long} days did it run? I heard it was fewer than the year before that.`);
});
