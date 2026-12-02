import { describe, expect, test } from "vitest";
import { translate } from "../../src/shared/i18n";
import {
  countUniqueReads,
  type NoteReadBatch,
  noteReadSegments,
  noteReadText,
  summarizeNoteRead,
} from "../../src/shared/noteRead";

const sayIn =
  (language: "en" | "zh-CN") =>
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

describe("shared noteRead (#3977)", () => {
  // protects=same-named Documents are counted by id, not by name: 3 Documents named "Meeting" show both names and 1 more, and 40 Documents with 20 distinct names show 38 more (40 total in zh-CN); fails_when=deduplication collapses by name
  test.each([
    {
      language: "en" as const,
      threeMeetings: {
        summary: "Meeting, Meeting and 1 more",
        did: "Read “Meeting”, “Meeting” and 1 more",
        doing: "Reading “Meeting”, “Meeting” and 1 more",
      },
      fortyWithTwentyNames: {
        summary: "Doc 01, Doc 02 and 38 more",
        did: "Read “Doc 01”, “Doc 02” and 38 more",
      },
    },
    {
      language: "zh-CN" as const,
      threeMeetings: {
        summary: "Meeting、Meeting 等 3 个文档",
        did: "读了“Meeting”、“Meeting”等 3 个文档",
        doing: "正在读“Meeting”、“Meeting”等 3 个文档",
      },
      fortyWithTwentyNames: {
        summary: "Doc 01、Doc 02 等 40 个文档",
        did: "读了“Doc 01”、“Doc 02”等 40 个文档",
      },
    },
  ])(
    "counts same-named Documents by id in $language",
    ({ language, threeMeetings, fortyWithTwentyNames }) => {
      const say = sayIn(language);
      const three = summarizeNoteRead(
        [
          { id: "d1", name: "Meeting" },
          { id: "d2", name: "Meeting" },
          { id: "d3", name: "Meeting" },
        ],
        null,
        say,
      );
      expect(three.documentIds).toEqual(["d1", "d2", "d3"]);
      expect(three.summary).toBe(threeMeetings.summary);
      expect(three.readBatch).toEqual({ names: ["Meeting", "Meeting"], total: 3 });
      if (!three.readBatch) throw new Error("Expected readBatch for three same-named Documents.");
      expect(noteReadText(three.readBatch, "did", say)).toBe(threeMeetings.did);
      expect(noteReadText(three.readBatch, "doing", say)).toBe(threeMeetings.doing);

      const forty = summarizeNoteRead(
        Array.from({ length: 40 }, (_, index) => ({
          id: `id-${index + 1}`,
          name: `Doc ${String((index % 20) + 1).padStart(2, "0")}`,
        })),
        null,
        say,
      );
      expect(forty.documentIds).toHaveLength(40);
      expect(forty.summary).toBe(fortyWithTwentyNames.summary);
      expect(forty.readBatch).toEqual({ names: ["Doc 01", "Doc 02"], total: 40 });
      if (!forty.readBatch) throw new Error("Expected readBatch for 40 Documents.");
      expect(noteReadText(forty.readBatch, "did", say)).toBe(fortyWithTwentyNames.did);
    },
  );

  // protects=nameless and whitespace-only Documents still count in documentIds and total without emitting empty quotes; fails_when=whitespace-only names render empty quotes or drop the Document from the count
  test.each(["en", "zh-CN"] as const)(
    "counts nameless and whitespace-only Documents in %s",
    (language) => {
      const say = sayIn(language);

      const singleBlank = summarizeNoteRead([{ id: "d1", name: "   \t  " }], null, say);
      expect(singleBlank).toEqual({ documentIds: ["d1"], summary: "" });

      const oneNamedOneBlank = summarizeNoteRead(
        [
          { id: "d1", name: "Alpha" },
          { id: "d2", name: "   " },
          { id: "d3", name: "" },
        ],
        null,
        say,
      );
      expect(oneNamedOneBlank.documentIds).toEqual(["d1", "d2", "d3"]);
      expect(oneNamedOneBlank.readBatch).toEqual({ names: ["Alpha"], total: 3 });
      expect(oneNamedOneBlank.summary).toBe(
        language === "en" ? "Alpha and 2 more" : "Alpha 等 3 个文档",
      );
      if (!oneNamedOneBlank.readBatch) throw new Error("Expected readBatch for oneNamedOneBlank.");
      expect(noteReadText(oneNamedOneBlank.readBatch, "did", say)).toBe(
        language === "en" ? "Read “Alpha” and 2 more" : "读了“Alpha”等 3 个文档",
      );

      const chineseOneNamed = summarizeNoteRead(
        [
          { id: "d1", name: "报告一" },
          { id: "d2", name: "  " },
        ],
        null,
        say,
      );
      expect(chineseOneNamed.summary).toBe(
        language === "en" ? "报告一 and 1 more" : "报告一等 2 个文档",
      );

      const allBlank = summarizeNoteRead(
        [
          { id: "d1", name: "" },
          { id: "d2", name: "  " },
          { id: "d3", name: "\n" },
        ],
        null,
        say,
      );
      expect(allBlank.documentIds).toEqual(["d1", "d2", "d3"]);
      expect(allBlank.readBatch).toEqual({ names: [], total: 3 });
      expect(allBlank.summary).toBe(language === "en" ? "3 Documents" : "3 个文档");
      if (!allBlank.readBatch) throw new Error("Expected readBatch for allBlank.");
      expect(noteReadText(allBlank.readBatch, "did", say)).toBe(
        language === "en" ? "Read 3 Documents" : "读了 3 个文档",
      );
      expect(noteReadText(allBlank.readBatch, "doing", say)).toBe(
        language === "en" ? "Reading 3 Documents" : "正在读 3 个文档",
      );
    },
  );

  // protects=Folder reads carry their Documents' count in every view and clip only the Folder or Document names while keeping counts fixed; fails_when=Folder counts vanish or segment joins diverge from localized text
  test.each(["en", "zh-CN"] as const)(
    "formats Folder reads and preserves clippable name segments in %s",
    (language) => {
      const say = sayIn(language);
      const harbour = summarizeNoteRead(
        Array.from({ length: 11 }, (_, index) => ({
          id: `h-${index + 1}`,
          name: `Harbour ${index + 1}`,
        })),
        { id: "folder-1", name: "Harbour" },
        say,
      );
      expect(harbour.documentIds).toHaveLength(11);
      expect(harbour.readBatch).toEqual({
        names: ["Harbour 1", "Harbour 2"],
        total: 11,
        folderId: "folder-1",
        folder: "Harbour",
      });
      expect(harbour.summary).toBe(
        language === "en" ? "Harbour · 11 Documents" : "Harbour · 11 个文档",
      );
      if (!harbour.readBatch) throw new Error("Expected readBatch for Folder read.");
      expect(noteReadText(harbour.readBatch, "did", say)).toBe(
        language === "en" ? "Read “Harbour” · 11 Documents" : "读了“Harbour” · 11 个文档",
      );
      expect(noteReadText(harbour.readBatch, "doing", say)).toBe(
        language === "en" ? "Reading “Harbour” · 11 Documents" : "正在读“Harbour” · 11 个文档",
      );

      const longA = "A".repeat(60);
      const longB = "B".repeat(60);
      const longBatch: NoteReadBatch = { names: [longA, longB], total: 40 };
      for (const kind of ["did", "doing", "item"] as const) {
        const segments = noteReadSegments(longBatch, kind, say);
        expect(segments.filter((segment) => segment.clip).map((segment) => segment.text)).toEqual([
          longA,
          longB,
        ]);
        const fixedText = segments
          .filter((segment) => !segment.clip)
          .map((segment) => segment.text)
          .join("");
        expect(fixedText).toContain(language === "en" ? "38 more" : "40 个文档");
        expect(segments.map((segment) => segment.text).join("")).toBe(
          noteReadText(longBatch, kind, say),
        );
      }

      const folderSegments = noteReadSegments(harbour.readBatch, "did", say);
      expect(folderSegments.filter((segment) => segment.clip)).toEqual([
        { text: "Harbour", clip: true },
      ]);
      expect(
        folderSegments
          .filter((segment) => !segment.clip)
          .map((segment) => segment.text)
          .join(""),
      ).toContain(language === "en" ? "· 11 Documents" : "· 11 个文档");
    },
  );

  // protects=countUniqueReads sums unique Document ids across Folder reads, batches, single reads, and overlapping sets; fails_when=counts sum calls instead of unique ids or double-count shared ids
  test("counts unique Document ids across mixed reads", () => {
    const folderIds = Array.from({ length: 11 }, (_, i) => `f-${i + 1}`);
    const batchIds = Array.from({ length: 40 }, (_, i) => `b-${i + 1}`);
    expect(
      countUniqueReads([
        { documentIds: folderIds },
        { documentId: "single-1" },
        { documentIds: batchIds },
      ]),
    ).toBe(52);
    // Overlap between Folder and single read does not double-count.
    expect(countUniqueReads([{ documentIds: folderIds }, { documentId: "f-3" }])).toBe(11);
    // Empty documentIds array counts 0, not 1.
    expect(countUniqueReads([{ documentIds: [] }])).toBe(0);
  });
});
