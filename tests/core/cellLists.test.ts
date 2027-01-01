/** A workbook's cells that are chosen from a list (#5137), in what a check gives and what it suggests. */
import { describe, expect, test } from "vitest";
import { cellLists } from "../../src/core/documents/formats/xlsxLists";
import { listAt } from "../../src/shared/cellLists";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";

const rule = (cells: string, formula: string, type = "list", more = "") =>
  `<dataValidation type="${type}"${more} allowBlank="1" sqref="${cells}"><formula1>${formula}</formula1></dataValidation>`;
const rules = (...each: string[]) =>
  `<dataValidations count="${each.length}">${each.join("")}</dataValidations>`;

// protects=a list typed in, on a hidden sheet, by name or written as Excel's extension is read for its own cells; fails_when=a cell of the form is taken for free text, or a cell beside it for one with a list
test("a cell's list is read however the workbook writes it", async () => {
  const book = new WorkbookBuilder();
  const form = book.sheet("The form");
  form.text("A1", "Question").text("C2", "Yes");
  form.after = `${rules(
    rule("C2:C4 E6", "&quot;Yes, No,N/A&quot;"),
    rule("D2", "Lists!$A$1:$A$2"),
    rule("D3", "Sizes"),
    rule("D4", "Lists!$B$1:$B$30"),
    rule("D5", "INDIRECT(A1)"),
    rule("D6", "10", "whole"),
    rule("D7", "&quot;Yes,No&quot;", "list", ' errorStyle="warning"'),
  )}<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:dataValidations count="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:dataValidation type="list"><x14:formula1><xm:f>Lists!$A$1:$A$2</xm:f></x14:formula1><xm:sqref>F2:F9</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>`;
  const lists = book.sheet("Lists");
  lists.state = "hidden";
  lists.text("A1", "是").text("A2", "否").text("C1", "Small").text("C2", "Large");
  for (let row = 1; row <= 30; row++) lists.text(`B${row}`, `Country ${row}`);
  book.name("Sizes", "Lists!$B$1:$B$30");
  book.name("Sizes", "Lists!$C$1:$C$2", "The form");

  const found = await cellLists(book.xlsx());
  const at = (cell: string, sheet = "The form") => listAt(found, `${sheet}!${cell}`);
  expect(at("C3")).toEqual(["Yes", "No", "N/A"]);
  expect(at("E6")).toEqual(["Yes", "No", "N/A"]);
  expect(at("D2")).toEqual(["是", "否"]);
  expect(at("D3")).toEqual(["Small", "Large"]);
  expect(at("F9")).toEqual(["是", "否"]);
  for (const cell of ["C5", "D4", "D5", "D6", "D7", "B2"]) expect(at(cell), cell).toBeNull();
  expect(at("C3", "Lists")).toBeNull();
});

const FORM = {
  en: {
    fact: "Staff may not work alone on client sites.",
    head: ["No.", "Question", "Answer"],
    alone: "Is lone working permitted on client sites?",
    others: ["Do you hold ISO 27001?", "Do you use subcontractors?"],
    values: ["Yes", "No"],
    long: "No. Staff may not work alone on client sites",
    line: "This cell takes only the values in its list.",
    write: "Write: ",
  },
  "zh-CN": {
    fact: "员工不得在客户现场单独作业。",
    head: ["序号", "问题", "回答"],
    alone: "是否允许员工在客户现场单独作业？",
    others: ["是否持有 ISO 27001 证书？", "是否使用分包商？"],
    values: ["是", "否"],
    long: "否，员工不得在客户现场单独作业",
    line: "这个单元格只能填列表里的选项。",
    write: "改为：",
  },
} as const;

describe.each(["en", "zh-CN"] as const)("an answer chosen from a list, %s", (language) => {
  const { fact, head, alone, others, values, long, line, write } = FORM[language];
  const [yes, no] = values;

  // protects=the AI is told what an answer's cell takes, and words its list hasn't are shown with that said; fails_when="No. Staff may not…" is copied for a cell that takes Yes or No, with no word of it
  test.each([
    [no, false],
    [long, true],
  ])(
    "is corrected to %j",
    async (written, isOffList) => {
      const book = new WorkbookBuilder();
      const sheet = book.sheet("Form");
      const rows = [
        head,
        ...[alone, ...others].map((question, at) => [`${at + 1}`, question, yes]),
      ];
      for (const [at, row] of rows.entries())
        for (const [column, text] of row.entries()) sheet.text(`${"ABC"[column]}${at + 1}`, text);
      sheet.after = rules(rule("C2:C4", `&quot;${values.join(",")}&quot;`));
      const { core, files, checked, asked } = await checkedFilesCore(fact, (text) =>
        text === yes
          ? { verdict: "overstated", change: { replace: yes, with: written } }
          : "nothing to check",
      );
      await core.updateSettings({ user: { language } });
      const { check } = await checked(await writeSourceFile(files, "Form.xlsx", book.xlsx()));
      const answers = asked.given.filter(({ text }) => text === yes);
      expect(answers).toHaveLength(3);
      for (const { takesOnly } of answers) expect(takesOnly).toEqual(values);
      expect(asked.given.filter(({ text, takesOnly }) => text !== yes && takesOnly)).toEqual([]);
      expect(asked.how.join("\n")).toContain("A cell with `takesOnly` can hold only one");
      const { text } = await core.fileCorrections(check.targetId);
      expect(text.split("\n").map((each) => each.trim())).toContain(
        `${write}1 — ${head[2]}: ${written}`,
      );
      expect(text.includes(line)).toBe(isOffList);
      await core.close();
    },
    60_000,
  );
});
