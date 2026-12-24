import { describe, expect, test } from "vitest";
import { type ChangeCounts, changeFact } from "../../src/renderer/src/changeFacts";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const t =
  (language: "en" | "zh-CN") =>
  (key: MessageKey, params?: MessageParams): string =>
    translate(language, key, params);

const row = (counts: Partial<ChangeCounts>): ChangeCounts => ({
  changed: 0,
  wrote: 0,
  tables: 0,
  ...counts,
});

describe("What a change came to in a Note, in words (#880), counted by paragraph (#1028)", () => {
  test.each([
    [row({ changed: 12 }), "Changed 12 paragraphs", "修改了 12 个段落"],
    [row({ changed: 1 }), "Changed 1 paragraph", "修改了 1 个段落"],
    [row({ wrote: 1 }), "Added 1 paragraph", "添加了 1 个段落"],
    [row({ wrote: 3 }), "Added 3 paragraphs", "添加了 3 个段落"],
    [row({ wrote: 3, tables: 1 }), "Added 3 paragraphs and a table", "添加了 3 个段落和 1 个表格"],
    [
      row({ changed: 4, tables: 1 }),
      "Changed 4 paragraphs and added a table",
      "修改了 4 个段落，添加了 1 个表格",
    ],
    [row({ tables: 2 }), "Added 2 tables", "添加了 2 个表格"],
  ])("%o", (counts, line, zhLine) => {
    expect(changeFact(t("en"), counts)).toBe(line);
    expect(changeFact(t("zh-CN"), counts)).toBe(zhLine);
  });
});

describe("Whole paragraphs removed, said as removed (#2356)", () => {
  // protects=a change that only removes whole paragraphs says what went, by the paragraph's label or first words and its sentences, in English and Chinese, one paragraph or several, one sentence or more; a removal beside another change still says it changed; fails_when=a removal reads as "Changed", or the counts or the name are wrong; no_claim=the Note's own text.
  test.each([
    [
      row({ changed: 1, removed: { paragraphs: 1, sentences: 3, start: "Parking" } }),
      "Removed the paragraph “Parking” (3 sentences)",
      "删除了“Parking”一段（3 句）",
    ],
    [
      row({ changed: 1, removed: { paragraphs: 1, sentences: 1, start: "停车位" } }),
      "Removed the paragraph “停车位” (1 sentence)",
      "删除了“停车位”一段（1 句）",
    ],
    [
      row({ changed: 1, removed: { paragraphs: 1, sentences: 2, start: "The boat leaves at…" } }),
      "Removed the paragraph “The boat leaves at…” (2 sentences)",
      "删除了“The boat leaves at…”一段（2 句）",
    ],
    [
      row({ changed: 2, removed: { paragraphs: 2, sentences: 5, start: "Parking" } }),
      "Removed 2 paragraphs (5 sentences)",
      "删除了 2 个段落（5 句）",
    ],
    [
      row({ changed: 2, removed: { paragraphs: 1, sentences: 3, start: "Parking" } }),
      "Changed 2 paragraphs",
      "修改了 2 个段落",
    ],
  ])("%o", (counts, line, zhLine) => {
    expect(changeFact(t("en"), counts)).toBe(line);
    expect(changeFact(t("zh-CN"), counts)).toBe(zhLine);
  });
});
