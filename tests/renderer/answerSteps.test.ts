import { describe, expect, test } from "vitest";
import type { AnswerToolCall, Citation } from "../../src/core/api";
import { citedBy } from "../../src/renderer/src/answerSteps";
import { documentReadText } from "../../src/renderer/src/answerStepWords";
import { translate } from "../../src/shared/i18n";

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

const citation = (passageId: string, page: number): Citation => ({
  passageId,
  documentId: "d1",
  documentName: "Doc d1",
  contentHash: "h",
  pageFrom: page,
  pageTo: page,
  location: { kind: "page", from: page, to: page },
  quote: "A quote.",
  check: "found",
  checkReason: null,
});

describe("an old Answer's Tool calls", () => {
  test("a Document read says which part, in English and Chinese", () => {
    const read: AnswerToolCall = {
      id: "r1",
      tool: "read_document",
      source: "documents",
      input: { document: "Filing", pages: "12–13" },
      status: "done",
      resultCount: 2,
      passages: ["a", "b"],
    };
    expect(documentReadText(en, read)).toBe("Read pages 12–13 of “Filing”");
    expect(documentReadText(zh, read)).toBe("读取了“Filing”第 12–13 页");
    expect(documentReadText(en, read, true)).toBe("Reading pages 12–13 of “Filing”…");
    expect(documentReadText(en, { ...read, resultCount: 0 })).toBe(
      "No passages read from “Filing”",
    );
    expect(documentReadText(zh, { ...read, resultCount: 0 })).toBe("未读取到“Filing”的内容");
  });

  // protects=#2768: the Citations of what an Answer wrote into a Note are sources it used, but not those of the last Answer written in as it was; fails_when=a write's are left out, or the last Answer's count; no_claim=which Citations a write keeps.
  test("a write's Citations are sources it used, beside the reply's", () => {
    const wrote: AnswerToolCall = {
      id: "w1",
      tool: "add_to_mind",
      source: "minds",
      input: {},
      status: "done",
      resultCount: null,
      mindChange: {
        mindId: "m1",
        created: false,
        request: "r1",
        proposals: 1,
        cited: 1,
        citations: [citation("p2", 1)],
      },
    };
    const reply = { ...citation("p1", 3), marker: 1 };
    expect(citedBy({ citations: [reply], toolCalls: [wrote] })).toEqual([reply, citation("p2", 1)]);
    const lastAnswer: AnswerToolCall = { ...wrote, input: { answer: true } };
    expect(citedBy({ citations: [reply], toolCalls: [lastAnswer] })).toEqual([reply]);
  });
});
