import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { WORD_ATOM_NODE } from "../../src/core/api";
import { blankAnswersOf } from "../../src/renderer/src/editor/blankAnswers";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const schema = getSchema(noteExtensions());

type Said = string | JSONContent;
const inline = (said: Said): JSONContent[] =>
  typeof said !== "string" ? [said] : said === "" ? [] : [{ type: "text", text: said }];
const paragraph = (...said: Said[]): JSONContent => ({
  type: "paragraph",
  content: said.flatMap(inline),
});
const heading = (said: string, level = 2): JSONContent => ({
  type: "heading",
  attrs: { level },
  content: inline(said),
});
const control = (label: string, info?: object): JSONContent => ({
  type: WORD_ATOM_NODE,
  attrs: { kind: "control", label, info: info ?? null },
});
const table = (rows: readonly (readonly Said[])[], headed = true): JSONContent => ({
  type: "table",
  content: rows.map((row, at) => ({
    type: "tableRow",
    content: row.map((said) => ({
      type: headed && at === 0 ? "tableHeader" : "tableCell",
      content: [paragraph(said)],
    })),
  })),
});
const list = (type: "orderedList" | "bulletList", items: readonly JSONContent[][]) => ({
  type,
  content: items.map((content) => ({ type: "listItem", content })),
});

const docOf = (...content: JSONContent[]) => schema.nodeFromJSON({ type: "doc", content });
const blanksIn = (...content: JSONContent[]) =>
  blankAnswersOf(docOf(...content)).map(({ words }) => words);

describe.each([
  {
    language: "en",
    head: ["No.", "Question", "Answer"],
    held: "Do you hold ISO 27001?",
    staff: "How many staff do you have?",
    alone: "Do your staff work alone?",
    why: "If no, say why",
    insurer: "Name of your insurer",
    yes: "Yes",
    boxes: ["☐ Yes ☐ No", "☒ Yes ☐ No"],
    prompt: "Click or tap here to enter text.",
    choose: "Choose an item.",
  },
  {
    language: "zh-CN",
    head: ["序号", "问题", "回答"],
    held: "是否持有 ISO 27001 证书？",
    staff: "贵公司有多少名员工？",
    alone: "员工是否单独作业？",
    why: "如否，请说明原因",
    insurer: "保险公司名称",
    yes: "是",
    boxes: ["☐ 是 ☐ 否", "☒ 是 ☐ 否"],
    prompt: "单击或点击此处输入文字。",
    choose: "选择一项。",
  },
])("a form's unanswered questions, $language", (form) => {
  const { head, held, staff, alone, why, insurer, yes, boxes, prompt, choose } = form;
  const [toTick = "", ticked = ""] = boxes;
  const answered = [
    ["1", held, yes],
    ["2", staff, "240"],
    ["3", alone, yes],
    ["4", `${held} 9001？`, yes],
    ["5", `2025 ${staff}`, "231"],
    ["6", `2024 ${staff}`, "220"],
    ["7", `2023 ${staff}`, "—"],
  ];

  // protects=an answer nobody wrote is named, whatever stands in its cell: nothing, a prompt, a choice not made or boxes with none ticked; fails_when=a form goes out with a placeholder for an answer and no word of it
  test("in a table, counts what only looks filled in, and a follow-up left empty", () => {
    const rows = [
      head,
      ...answered,
      ["8", why, ""],
      ["9", insurer, ""],
      ["10", `A ${held}`, prompt],
      ["11", `B ${held}`, control(choose, { prompt: true, choice: true })],
      ["12", `C ${held}`, toTick],
      ["13", `D ${held}`, control("☐")],
      ["14", `E ${held}`, "____"],
    ];
    const asked = [why, insurer, ...["A", "B", "C", "D"].map((each) => `${each} ${held}`)];
    expect(blanksIn(table([...rows.slice(0, -1), ["14", `E ${held}`, yes]]))).toEqual(asked);
    // As many blank as answered: nobody has filled this one in yet.
    expect(blanksIn(table(rows))).toEqual([]);
    expect(
      blanksIn(table([head, ...answered, ["8", held, ticked], ["9", held, control("☒")]])),
    ).toEqual([]);
    expect(
      blanksIn(table([head, ...answered, ["8", held, control(yes, { choice: true })]])),
    ).toEqual([]);
  });

  // protects=a press lands in the cell the answer goes in; fails_when=it lands on the question or in another row
  test("gives the place its answer goes in", () => {
    const doc = docOf(paragraph("x"), table([head, ...answered, ["8", why, ""]]), paragraph("y"));
    const [blank] = blankAnswersOf(doc);
    const cell = blank && doc.nodeAt(blank.at);
    expect([cell?.type.name, cell?.textContent]).toEqual(["tableCell", ""]);
    expect(blank && doc.resolve(blank.at).parent.textContent).toBe(`8${why}`);
  });

  // protects=a form with its answers under its questions reads as a table does; fails_when=an empty answer under a heading isn't named
  test("in lines, counts a question with nothing under it", () => {
    const long = `${yes}. `.repeat(20);
    expect(
      blanksIn(
        ...[held, staff, alone].flatMap((each) => [heading(each), paragraph(long)]),
        heading(`2025 ${staff}`),
        paragraph(""),
        heading("3", 1),
      ),
    ).toEqual([`2025 ${staff}`]);
    expect(
      blanksIn(
        ...[held, staff, alone].flatMap((each, at) => [
          paragraph(`${at + 1}. ${each}`),
          paragraph(yes),
        ]),
        paragraph(`4. 2025 ${staff}`),
        paragraph(control(prompt)),
        paragraph(`5. ${held} ${toTick}`),
      ),
    ).toEqual([`4. 2025 ${staff}`, `5. ${held}`]);
  });

  // protects=the line never speaks of a report; fails_when=an empty cell of its figures, a table under a question or a closing list of open questions counts
  test("says nothing of a table of figures, a section's own row or a list of open questions", () => {
    expect(
      blanksIn(
        table([
          ["Region", "2024", "2025"],
          ["North", "12", ""],
          ["South", "14", "15"],
        ]),
      ),
    ).toEqual([]);
    expect(
      blanksIn(
        table([
          head,
          ["1", insurer, ""],
          ["1.1", held, yes],
          ["1.2", staff, "240"],
          ["2", insurer, ""],
          ["2.1", alone, yes],
        ]),
      ),
    ).toEqual([]);
    expect(
      blanksIn(
        ...[held, staff, alone].flatMap((each) => [heading(each), table(answered)]),
        list("bulletList", [[paragraph(held)], [paragraph(staff)], [paragraph(alone)]]),
      ),
    ).toEqual([]);
  });
});
