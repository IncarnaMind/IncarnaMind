/** The words of a file's pictures in the copy of it an AI reads, and a report's quotes of them (#5038). */
import { describe, expect, it } from "vitest";
import { formatDocumentUnitsText } from "../../src/core/agents/conversationFilesPagedText";
import {
  type ResolveReportFileQuoteDeps,
  resolveReportFileQuote,
} from "../../src/core/agents/reportFileQuote";
import { READ_FROM_PICTURE } from "../../src/core/answers/readFromPicture";
import { withPictures } from "../../src/core/documents/pictures/pictureWords";
import { readFrom } from "../../src/core/exports/readFrom";

const words = (text: string) => ({ source: "1", reader: "test", text, lines: [], unsure: [] });
const units = [
  withPictures({ page: 1, kind: "page" as const, text: "Fees rise in spring." }, [
    words("Crane hire\t$315"),
  ]),
  withPictures({ page: 2, kind: "page" as const, text: "Crane hire is booked a day ahead." }, [
    words("Quarterly storage\t$1,240\nNight berth\t$2,075"),
  ]),
  { page: 3, kind: "page" as const, text: "The office is open every day." },
];
const passages = [
  { passageId: "own", pageFrom: 1, pageTo: 3, text: units.map(({ text }) => text).join("\n") },
  { passageId: "one", pageFrom: 1, pageTo: 1, text: "Crane hire\t$315" },
  {
    passageId: "two",
    pageFrom: 2,
    pageTo: 2,
    text: "Quarterly storage\t$1,240\nNight berth\t$2,075",
  },
];

const quoted = (quote: string) => {
  const cited: string[] = [];
  const deps: ResolveReportFileQuoteDeps = {
    lookupFile: () => ({
      kind: "document",
      documentId: "d1",
      name: "Fees",
      contentHash: "v1",
      fullRelPath: "Fees.txt",
    }),
    liveById: new Map([["d1", { name: "Fees", contentHash: "v1" }]]),
    usableInScope: () => true,
    notCited: () => false,
    pageTexts: () => units,
    passagesOf: () => passages,
    citeQuote: (passageId, words) => {
      cited.push(passageId);
      const passage = passages.find((each) => each.passageId === passageId);
      return {
        passageId,
        documentId: "d1",
        documentName: "Fees",
        contentHash: "v1",
        pageFrom: passage?.pageFrom ?? null,
        pageTo: passage?.pageTo ?? null,
        location: null,
        quote: words,
        check: "found",
        checkReason: null,
      };
    },
  };
  const outcome = resolveReportFileQuote({ file: "Fees.txt", quote }, deps);
  return { kind: outcome.kind, cited: cited.at(-1) };
};

describe("the words of a file's pictures", () => {
  it("follow their page's own text in the copy, told apart from it", () => {
    expect(formatDocumentUnitsText(units)).toBe(
      [
        "[Page 1]\nFees rise in spring.",
        `[Page 1]\n${READ_FROM_PICTURE}\nCrane hire\t$315`,
        "[Page 2]\nCrane hire is booked a day ahead.",
        `[Page 2]\n${READ_FROM_PICTURE}\nQuarterly storage\t$1,240\nNight berth\t$2,075`,
        "[Page 3]\nThe office is open every day.",
      ].join("\n\n"),
    );
  });

  it("are quoted by a report from their own Passage, and the file's words from its own", () => {
    expect(quoted("Quarterly storage $1,240")).toEqual({ kind: "found", cited: "two" });
    expect(quoted("Crane hire is booked a day ahead.")).toEqual({ kind: "found", cited: "own" });
    expect(quoted("Crane hire $1,240").kind).toBe("not-found");
  });

  it("are said to be from a picture where an export names the source", () => {
    expect(readFrom([units[1] as (typeof units)[number]], "Night berth $2,075")).toBe("picture");
    expect(readFrom([units[1] as (typeof units)[number]], "booked a day ahead")).toBeNull();
    expect(readFrom([units[1] as (typeof units)[number]], "Night berth $9,999")).toBeNull();
  });
});
