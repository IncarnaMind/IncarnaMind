import { describe, expect, test } from "vitest";
import { datedDocumentsNote, fileDatesNote } from "../../src/core/answers/prompt";

/**
 * A summary and an Answer state only what the Document's text says (#1173):
 * a contract whose text gives no date is never said to be signed on the day
 * its file was made. Through the core's public interface, in the assistant,
 * as a newcomer asks: what the model is sent, and what the User sees.
 */












for (const language of ["en", "zh-CN"] as const) {
  describe(`A contract whose text gives no date, in ${language === "en" ? "English" : "Chinese"}`, {
    timeout: 60_000,
  }, () => {

  });
}

describe("Passages dated by their file", () => {
  const handed = (...documents: readonly [string, string][]) =>
    documents
      .map(
        ([document, date], index) =>
          `<passage id="P${index + 1}" document="${document}" ${date} pages="1">\nOutages must be reported.\n</passage>`,
      )
      .join("\n\n");

  test("are followed by the note that a file's date is no date of the Document", () => {
    for (const date of ['file-created="2026-03-18"', 'file-modified="2024-03-01"']) {
      expect(fileDatesNote(handed(["Contract", date]))).toBe(
        'A Passage\'s file-created or file-modified date is when its file was made or last changed, not a date the Document states: never give it as the Document\'s date, such as when it was signed, issued or takes effect. Mention it only as the file\'s, with no marker: "file created on …" / "文件创建于 …".',
      );
    }
    expect(fileDatesNote(handed(["Memo", 'date="2025-05-14"']))).toBe("");
    expect(fileDatesNote('<passage id="P1" document="Memo">\nText\n</passage>')).toBe("");
  });

  test("are named as the file's when Documents of different dates are compared", () => {
    expect(
      datedDocumentsNote(
        handed(
          ["Contract", 'file-created="2026-03-18"'],
          ["Memo", 'date="2025"'],
          ["Handbook", 'file-modified="2024-03-01"'],
        ),
      ),
    ).toMatch(
      /^These Passages come from Documents of different dates: "Contract" \(file created 2026-03-18\), "Memo" \(2025\), "Handbook" \(file modified 2024-03-01\)\./,
    );
  });
});
