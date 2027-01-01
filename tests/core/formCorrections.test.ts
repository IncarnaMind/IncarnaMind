/** A form checked as a file: a questionnaire's row is judged whole, and its answer is one cell of it. */
import { describe, expect, test } from "vitest";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { paragraph, table, wordFile } from "../helpers/word";

const FORM = {
  en: {
    facts:
      "Staff may not work alone on client sites. Public liability insurance: sum insured £5m, for claims made within 5 years.",
    title: "Supplier questionnaire",
    head: ["No.", "Question", "Answer"],
    alone: ["17", "Is lone working permitted on client sites? (Yes or No)", "Yes"],
    insured: ["25", "What sum is insured, for claims within 5 years?", "£10m"],
    yes: { replace: "Yes", with: "No" },
    sum: { replace: "£10m", with: "£5m" },
    write: [
      "Write: 17 — Is lone working permitted on client sites? (Yes or No); No",
      "Write: 25 — What sum is insured, for claims within 5 years?; £5m",
    ],
    cell: "Now: Is lone working permitted on client sites? (Yes or No) — Answer: Yes\nWrite: Is lone working permitted on client sites? (Yes or No) — Answer: No",
  },
  "zh-CN": {
    facts: "员工不得在客户现场单独作业。公众责任险的保险金额为500万元，适用于5年内提出的索赔。",
    title: "供应商问卷",
    head: ["序号", "问题", "回答"],
    alone: ["17", "是否允许员工在客户现场单独作业？", "是"],
    insured: ["25", "公众责任险的保险金额是多少？", "1000万元"],
    yes: { replace: "是", with: "否" },
    sum: { replace: "1000万元", with: "500万元" },
    write: [
      "改为：17 — 是否允许员工在客户现场单独作业？; 否",
      "改为：25 — 公众责任险的保险金额是多少？; 500万元",
    ],
    cell: "原文：是否允许员工在客户现场单独作业？ — 回答: 是\n改为：是否允许员工在客户现场单独作业？ — 回答: 否",
  },
} as const;

describe.each(["en", "zh-CN"] as const)("a form's wrong answers, %s", (language) => {
  const form = FORM[language];
  const correctionsOf = async (name: string, data: Uint8Array) => {
    const { core, checked, files } = await checkedFilesCore(form.facts, (text) =>
      text.includes(form.insured[2])
        ? { verdict: "contradicted", change: form.sum }
        : text.endsWith(form.alone[2]) || text === form.yes.replace
          ? { verdict: "contradicted", change: form.yes }
          : "nothing to check",
    );
    await core.updateSettings({ user: { language } });
    const { document } = await checked(await writeSourceFile(files, name, data));
    const check = await core.readCheckDoc({ kind: "file", documentId: document.id });
    if (!check) throw new Error("The file has no check.");
    return (await core.fileCorrections(check.targetId)).text;
  };

  // protects=a wrong answer in a form is given back with its question and the right answer in its own cell; fails_when=the change is dropped since the result stands on the row's number, or 是 is changed in the question
  test("a Word form's row is written with the right answer", async () => {
    const text = await correctionsOf(
      "Form.docx",
      wordFile({
        body: `${paragraph(form.title, { style: "Title" })}${table([[...form.head], [...form.alone], [...form.insured]])}`,
      }),
    );
    for (const line of form.write) expect(text).toContain(line);
  });

  // protects=the same form as a workbook reads as well; fails_when=the correction says to write 否 for 是, a word of the question too
  test("a workbook's answer is written in its cell", async () => {
    const book = new WorkbookBuilder();
    const sheet = book.sheet("Form");
    const [, question, answer] = form.alone;
    sheet.text("A1", form.head[1]).text("B1", form.head[2]);
    sheet.text("A2", question).text("B2", answer);
    expect(await correctionsOf("Form.xlsx", book.xlsx())).toContain(form.cell);
  });
});
