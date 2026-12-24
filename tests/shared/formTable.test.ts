import { expect, it } from "vitest";
import type { SourceGrid } from "../../src/shared/charts";
import { isFormLabel, isQuestion } from "../../src/shared/formTable";

const gridOf = (rows: readonly (readonly string[])[], headed = true): SourceGrid =>
  rows.map((row, at) =>
    row.map((text) => ({ text, citation: null, header: headed && at === 0, continued: false })),
  );

/** The words of the cells left out of a check. */
const leftOut = (rows: readonly (readonly string[])[], headed = true) => {
  const grid = gridOf(rows, headed);
  return rows.map((row, at) => row.filter((_, cell) => isFormLabel(grid, at, cell)));
};

it("reads a question as one only where it states nothing before it asks", () => {
  for (const words of [
    "Do you hold ISO 27001?",
    "3. How many staff do you have? (full-time only)",
    "贵公司有多少名员工？（仅全职）",
    "Is it held? When does it end?",
  ])
    expect(isQuestion(words), words).toBe(true);
  for (const words of [
    "We hold ISO 27001. Do you?",
    "Sum insured",
    "我们有 240 名员工。够吗？",
    "",
  ])
    expect(isQuestion(words), words).toBe(false);
});

it("leaves out a form's questions and the numbers of its rows, in both languages", () => {
  expect(
    leftOut([
      ["No.", "Question", "Answer"],
      ["1", "Do you hold ISO 27001?", "Yes"],
      ["2", "How many staff do you have?", "240"],
      ["3", "Do you use subcontractors?", ""],
      ["4", "Attach your insurance certificate.", "Attachment 3"],
    ]),
  ).toEqual([
    [],
    ["1", "Do you hold ISO 27001?"],
    ["2", "How many staff do you have?"],
    ["3", "Do you use subcontractors?"],
    ["4"],
  ]);
  expect(
    leftOut(
      [
        ["序号", "问题", "回答"],
        ["1.1", "是否持有 ISO 27001 证书？", "是"],
        ["1.2", "有多少名员工？", "240"],
        ["2.1", "是否使用分包商？", "否"],
      ],
      false,
    ),
  ).toEqual([
    [],
    ["1.1", "是否持有 ISO 27001 证书？"],
    ["1.2", "有多少名员工？"],
    ["2.1", "是否使用分包商？"],
  ]);
});

it("still asks about a rank, which can be wrong", () => {
  expect(
    leftOut([
      ["Rank", "Customer", "Revenue"],
      ["1", "Harbour Foods", "£4.2m"],
      ["2", "Alder Logistics", "£3.9m"],
      ["3", "Quay & Sons", "£2.1m"],
    ]).flat(),
  ).toEqual([]);
});

it("still asks about a question alone in an ordinary table, and a requirement that asks nothing", () => {
  expect(
    leftOut([
      ["Topic", "Finding"],
      ["Why did revenue fall 12% in 2025?", "Two contracts ended"],
      ["Margin", "31%"],
      ["Headcount", "240"],
    ]).flat(),
  ).toEqual([]);
  expect(
    leftOut([
      ["Ref", "Requirement", "Response"],
      ["1", "The supplier holds ISO 27001.", "Compliant"],
      ["2", "The supplier answers within 4 hours.", "Compliant"],
    ]).flat(),
  ).toEqual([]);
});

it("still asks about a question with no cell for its answer, and a column that scores the rows", () => {
  expect(leftOut([["Open questions"], ["Do we renew?"], ["Who signs?"]]).flat()).toEqual([]);
  expect(
    leftOut([
      ["Priority", "Question", "Answer"],
      ["1", "Do you hold ISO 27001?", "Yes"],
      ["1", "Do you use subcontractors?", "No"],
      ["2", "Do you test backups?", "Yes"],
    ]).flat(),
  ).toEqual(["Do you hold ISO 27001?", "Do you use subcontractors?", "Do you test backups?"]);
});
