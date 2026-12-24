import { expect, test } from "vitest";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { blockCount } from "../../src/renderer/src/viewer/drawLimits";
import { parseMarkdown } from "../../src/renderer/src/viewer/markdown";
import { paragraph, run, wordFile } from "../helpers/word";

test("the blocks inside quotes, lists and tables count as drawn", () => {
  const count = (text: string) => blockCount(parseMarkdown(text));
  expect(count("One.\n\nTwo.")).toBe(2);
  expect(count("> One.\n>\n> Two.")).toBe(3);
  expect(count("| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |")).toBeGreaterThanOrEqual(3);
  const items = 50;
  expect(count("- item\n".repeat(items))).toBeGreaterThanOrEqual(items);
});

test("a Word file's empty paragraphs, and those in its tables, count as drawn", async () => {
  const body = `${paragraph(run("One."))}<w:p/><w:p/><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>`;
  expect((await extractDocx(wordFile({ body }))).paragraphs).toBe(4);
});
