import { describe, expect, test } from "vitest";
import { plainText } from "../../src/shared/plainText";

describe("plainText (#4872)", () => {
  // protects=plainText strips Markdown italics, bold, code, links and strikethrough in English and Chinese while leaving literal * and _ inside Latin/numeric words and arithmetic untouched; fails_when=single * or _ leaks into previews or 2*3*4 / Harbour_Operations_Manual / snake_case lose characters
  test.each([
    [
      "single-asterisk italics in English",
      "I have drafted a one-page board summary covering *Harbour-Operations-Manual-2026*, with figures.",
      "I have drafted a one-page board summary covering Harbour-Operations-Manual-2026, with figures.",
    ],
    [
      "single-underscore italics in English",
      "Read _Harbour notes_ carefully.",
      "Read Harbour notes carefully.",
    ],
    [
      "multiple italics on one line",
      "Both *first* and *second* and _third_.",
      "Both first and second and third.",
    ],
    ["single-character italics", "Mark *x* and _y_.", "Mark x and y."],
    [
      "bold and bold-italic",
      "**Bold**, __strong__, ***both***, ___all___.",
      "Bold, strong, both, all.",
    ],
    [
      "strikethrough and inline code",
      "Replace ~~old~~ with `new_value`.",
      "Replace old with new_value.",
    ],
    [
      "inline code preserves literal stars and underscores",
      "Run `2*3*4` and `*glob*` and `a_b`.",
      "Run 2*3*4 and *glob* and a_b.",
    ],
    [
      "links and images with emphasis",
      "See [*Harbour report*](https://example.com/a_b) and ![chart](pic.png).",
      "See Harbour report and chart.",
    ],
    ["arithmetic without spaces stays literal", "Compute 2*3*4 = 24.", "Compute 2*3*4 = 24."],
    ["arithmetic with spaces stays literal", "Compute 2 * 3 * 4 = 24.", "Compute 2 * 3 * 4 = 24."],
    ["intraword asterisks stay literal", "foo*bar*baz stays intact.", "foo*bar*baz stays intact."],
    [
      "underscored names stay literal",
      "Open Harbour_Operations_Manual and snake_case.",
      "Open Harbour_Operations_Manual and snake_case.",
    ],
    [
      "two underscored filenames on one line stay literal",
      "Compare file_one.md and file_two.md.",
      "Compare file_one.md and file_two.md.",
    ],
    [
      "underscored name inside italics",
      "Read *Harbour_Operations_Manual* first.",
      "Read Harbour_Operations_Manual first.",
    ],
    [
      "unmatched delimiter stays literal",
      "Note *unclosed and _also open",
      "Note *unclosed and _also open",
    ],
    ["Chinese italics beside Han characters", "*港口*运营", "港口运营"],
    [
      "Chinese italics inside a sentence",
      "已完成关于*港口*运营的一页摘要。",
      "已完成关于港口运营的一页摘要。",
    ],
    ["Chinese underscore italics inside a sentence", "请先查看_重点_内容。", "请先查看重点内容。"],
    [
      "Chinese italics inside punctuation",
      "参考《*港口运营手册*》中的**关键数据**。",
      "参考《港口运营手册》中的关键数据。",
    ],
    [
      "Chinese mixed bold, italics, code, and links",
      "摘要涵盖*2026港口手册*、`v2`与[补充报告](https://example.com)。",
      "摘要涵盖2026港口手册、v2与补充报告。",
    ],
    [
      "headings, blockquotes, lists, footnotes",
      "## *Summary*[^1]\n> - **Item** _one_",
      "Summary Item one",
    ],
  ])("%s", (_label, input, expected) => {
    expect(plainText(input)).toBe(expected);
  });
});
