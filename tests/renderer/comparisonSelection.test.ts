import { expect, test, vi } from "vitest";
import { comparisonCellsInTable } from "../../src/renderer/src/comparisonSelection";
import { headlessEditor } from "../helpers/editor";

vi.mock("../../src/renderer/src/core", () => ({ core: { on: () => () => {} } }));

test("a hidden column's cells are not among the cells to select", () => {
  const editor = headlessEditor();
  editor.commands.insertContent({
    type: "comparisonTable",
    attrs: {
      id: "table",
      questions: [
        { id: "visible", text: "Visible" },
        { id: "hidden", text: "Hidden", hidden: true },
      ],
    },
    content: [
      {
        type: "comparisonRow",
        attrs: { documentId: "document" },
        content: [
          {
            type: "comparisonCell",
            attrs: { questionId: "visible", status: "done" },
            content: [{ type: "paragraph" }],
          },
          {
            type: "comparisonCell",
            attrs: { questionId: "hidden", status: "done" },
            content: [{ type: "paragraph" }],
          },
        ],
      },
    ],
  });
  const handle = { editor, tableId: "table" };

  expect(comparisonCellsInTable(handle)).toEqual([
    { documentId: "document", questionId: "visible" },
  ]);
});
