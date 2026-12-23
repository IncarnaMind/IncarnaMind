import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { withoutMailThread } from "../../src/core/answers/checks/mailThread";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { sentencesToCheck } from "../../src/renderer/src/editor/healthCounts";
import { checkMailThread, mailThreadChecked } from "../../src/shared/mailThread";
import { note, readMind, writeMind } from "../helpers/minds";

const heading = (text: string): JSONContent => ({
  type: "heading",
  attrs: { id: randomUUID(), level: 1 },
  content: [{ type: "text", text }],
});
const broken = (...lines: string[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: lines.flatMap((text, at) => [
    ...(at > 0 ? [{ type: "hardBreak" }] : []),
    { type: "text", text },
  ]),
});
const quote = (...texts: string[]): JSONContent => ({
  type: "blockquote",
  attrs: { id: randomUUID() },
  content: texts.map((text) => note(text)),
});

/** What the Note's check reads, as the core plans it; the card must count the same. */
function asked(blocks: JSONContent[], threadChecked = false): string[] {
  const doc = new Y.Doc();
  const client = { doc, blocks: doc.getXmlFragment("prosemirror") };
  writeMind(client, blocks);
  if (threadChecked) checkMailThread(doc);
  const read = withoutMailThread(client.blocks, everySentence(client.blocks)).map(
    ({ text }) => text,
  );
  const counted = sentencesToCheck(
    EditorState.create({ doc: readMind(client) }),
    new Set(),
    undefined,
    [],
    mailThreadChecked(doc),
  ).map(({ text }) => text);
  expect(counted.every((text) => read.includes(text))).toBe(true);
  expect(read.filter((text) => /\d/u.test(text))).toEqual(
    counted.filter((text) => /\d/u.test(text)),
  );
  return read;
}

const CASES = [
  {
    language: "en",
    own: "The ferry carried 218,600 people in 2025.",
    theirs: "I heard it was 250,000.",
    answer: "No, it was 218,600.",
    intro: "On Mon, 15 Dec 2025 at 09:12, Ada Okafor wrote:",
    introParts: ["On Mon, 15 Dec 2025 at 09:12, Ada Okafor <ada@example.org>", "wrote:"],
    headers: [
      "From: Ada Okafor",
      "Sent: Monday, 15 December 2025 09:12",
      "To: Jo Lindqvist",
      "Subject: The ferry",
    ],
    rule: "-----Original Message-----",
    route: ["From: the harbour, 23:40", "To: the island, 0:15"],
    memo: ["From: Jo Lindqvist", "To: the board", "Date: 15 December 2025", "Subject: Ferry"],
  },
  {
    language: "zh-CN",
    own: "2025年渡轮共运送乘客218,600人次。",
    theirs: "听说是25万人次。",
    answer: "不对，是218,600人次。",
    intro: "在 2025年12月15日，上午9:12，李女士 <li@example.org> 写道：",
    introParts: ["李女士 <li@example.org> 于2025年12月15日周一", "09:12写道："],
    headers: ["发件人：李女士", "发送时间：2025年12月15日 9:12", "收件人：林乔", "主题：渡轮"],
    rule: "------------------ 原始邮件 ------------------",
    route: ["发件人：港务局，23:40", "收件人：岛上，0:15"],
    memo: ["发件人：林乔", "收件人：董事会", "日期：2025年12月15日", "主题：渡轮"],
  },
] as const;

describe.each(CASES)("the mail thread below a draft ($language)", (c) => {
  test("is left out from the line that says who wrote it", () => {
    expect(asked([note(c.own), note(c.intro), note(c.theirs)])).toEqual([c.own]);
    expect(asked([note(c.own), ...c.introParts.map((each) => note(each)), note(c.theirs)])).toEqual(
      [c.own],
    );
  });

  test("is left out from its From, Sent, To and Subject", () => {
    const lines = [note(c.rule), ...c.headers.map((each) => note(each)), note(c.theirs)];
    expect(asked([note(c.own), ...lines])).toEqual([c.own]);
    expect(asked([note(c.own), broken(...c.headers), note(c.theirs)])).toEqual([c.own]);
    expect(asked([broken(c.own, ...c.headers, c.theirs)])).toEqual([c.own]);
  });

  test("keeps the User's answers between the quoted lines", () => {
    expect(asked([note(c.intro), quote(c.theirs), note(c.answer), quote(c.theirs)])).toEqual([
      c.answer,
    ]);
    expect(
      asked([note(c.intro), note(`> ${c.theirs}`), note(c.answer), note(`> ${c.theirs}`)]),
    ).toEqual([c.answer]);
  });

  test("is checked once the User asks", () => {
    expect(asked([note(c.own), note(c.intro), note(c.theirs)], true)).toContain(c.theirs);
  });

  test("is no thread: a list with From and To, a memo, a mail alone, a quote in a report", () => {
    const after = [note(c.theirs)];
    expect(asked([note(c.own), ...c.route.map((each) => note(each)), ...after])).toContain(
      c.theirs,
    );
    expect(asked([note(c.own), ...c.memo.map((each) => note(each)), ...after])).toContain(c.theirs);
    expect(asked([heading("Ferry"), ...c.headers.map((each) => note(each)), ...after])).toContain(
      c.theirs,
    );
    expect(asked([note(c.own), quote(c.theirs)])).toContain(c.theirs);
  });
});
