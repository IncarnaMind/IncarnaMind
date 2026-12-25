import { describe, expect, test, vi } from "vitest";
import type { WordImportReport } from "../../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

vi.mock("../../src/renderer/src/i18n", () => ({ useT: vi.fn() }));
vi.mock("../../src/renderer/src/core", () => ({ core: {} }));
vi.mock("../../src/renderer/src/store", () => ({ useAppStore: vi.fn() }));
vi.mock("../../src/renderer/src/documentBeside", () => ({ openDocumentBeside: vi.fn() }));
vi.mock("../../src/renderer/src/wordImport", () => ({ useWordImport: vi.fn() }));
vi.mock("../../src/renderer/src/editor/WordAtomView", () => ({ wordAtomName: () => "field" }));

const { wordFileTooltip } = await import("../../src/renderer/src/editor/WordOrigin");

const baseReport: WordImportReport = {
  paragraphs: 3,
  headings: 0,
  listItems: 0,
  tables: 0,
  images: 0,
  links: 0,
  kept: {},
  changes: 0,
  comments: 0,
  sections: 1,
};

const tFor = (lang: "en" | "zh-CN") => (key: MessageKey, params?: MessageParams) =>
  translate(lang, key, params);

describe("wordFileTooltip citation restoration line (#109)", () => {
  test("says nothing about Citations when the file held no IncarnaMind marks", () => {
    const en = wordFileTooltip(baseReport, tFor("en"), "en");
    const zh = wordFileTooltip(baseReport, tFor("zh-CN"), "zh-CN");
    expect(en).not.toContain("Citation");
    expect(zh).not.toContain("引用");
  });

  test("formats singular and plural lines in English", () => {
    const one = wordFileTooltip(
      {
        ...baseReport,
        citations: { restored: 1, changed: 1, unknown: 1, outOfReach: 1, tracked: 1 },
      },
      tFor("en"),
      "en",
    );
    expect(one).toContain(
      "1 Citation came back. 1 stays as a footnote: its text was changed in Word. 1 stays as a footnote: this computer has no record of it. 1 stays as a footnote: this note can’t use the Document it cites. 1 stays as it is: it is inside a tracked change.",
    );

    const many = wordFileTooltip(
      {
        ...baseReport,
        citations: { restored: 12, changed: 2, unknown: 2, outOfReach: 2, tracked: 2 },
      },
      tFor("en"),
      "en",
    );
    expect(many).toContain(
      "12 Citations came back. 2 stay as footnotes: their text was changed in Word. 2 stay as footnotes: this computer has no record of them. 2 stay as footnotes: this note can’t use the Documents they cite. 2 stay as they are: they are inside tracked changes.",
    );
  });

  test("formats singular and plural lines in Simplified Chinese", () => {
    const one = wordFileTooltip(
      {
        ...baseReport,
        citations: { restored: 1, changed: 1, unknown: 1, outOfReach: 1, tracked: 1 },
      },
      tFor("zh-CN"),
      "zh-CN",
    );
    expect(one).toContain(
      "恢复了 1 个引用。1 处保留为脚注：文字在 Word 中改过。1 处保留为脚注：这台电脑上没有它的记录。1 处保留为脚注：这篇笔记不能使用它引用的文档。1 处保持原样：位于修订中。",
    );

    const many = wordFileTooltip(
      {
        ...baseReport,
        citations: { restored: 12, changed: 2, unknown: 2, outOfReach: 2, tracked: 2 },
      },
      tFor("zh-CN"),
      "zh-CN",
    );
    expect(many).toContain(
      "恢复了 12 个引用。2 处保留为脚注：文字在 Word 中改过。2 处保留为脚注：这台电脑上没有它们的记录。2 处保留为脚注：这篇笔记不能使用它们引用的文档。2 处保持原样：位于修订中。",
    );
  });

  test("says how many Citations the file no longer holds (#4949)", () => {
    const line = (missing: number, lang: "en" | "zh-CN") =>
      wordFileTooltip(
        {
          ...baseReport,
          citations: { restored: 2, changed: 0, unknown: 0, outOfReach: 0, tracked: 0, missing },
        },
        tFor(lang),
        lang,
      );
    expect(line(1, "en")).toContain("2 Citations came back. 1 Citation is no longer in the file.");
    expect(line(3, "en")).toContain(
      "2 Citations came back. 3 Citations are no longer in the file.",
    );
    expect(line(1, "zh-CN")).toContain("恢复了 2 个引用。1 个引用已不在文件中。");
    expect(line(3, "zh-CN")).toContain("恢复了 2 个引用。3 个引用已不在文件中。");
  });
});
