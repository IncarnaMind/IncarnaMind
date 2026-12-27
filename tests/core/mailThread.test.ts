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

const mailQuote = (...texts: string[]): JSONContent => ({
  ...quote(...texts),
  attrs: { id: randomUUID(), mail: true },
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
    cost: "A ticket cost €4.20 then.",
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
    report: {
      findings: "Findings",
      failed: "The pump failed on 12 May.",
      intro: "On 12 May 2024 at 14:30, the site manager wrote:",
      quotation: "“The pump has been off since noon.”",
      log: "The log shows it stopped at 13:10.",
      costs: "Costs",
      cost: "Repairs cost £12,400.",
    },
  },
  {
    language: "zh-CN",
    own: "2025年渡轮共运送乘客218,600人次。",
    theirs: "听说是25万人次。",
    cost: "当时单程票为4.20欧元。",
    answer: "不对，是218,600人次。",
    intro: "在 2025年12月15日，上午9:12，李女士 <li@example.org> 写道：",
    introParts: ["李女士 <li@example.org> 于2025年12月15日周一", "09:12写道："],
    headers: ["发件人：李女士", "发送时间：2025年12月15日 9:12", "收件人：林乔", "主题：渡轮"],
    rule: "------------------ 原始邮件 ------------------",
    route: ["发件人：港务局，23:40", "收件人：岛上，0:15"],
    memo: ["发件人：林乔", "收件人：董事会", "日期：2025年12月15日", "主题：渡轮"],
    report: {
      findings: "调查结果",
      failed: "水泵于5月12日发生故障。",
      intro: "在 2024年5月12日 14:30，现场经理写道：",
      quotation: "“水泵从中午起就停了。”",
      log: "日志显示水泵于13:10停机。",
      costs: "费用",
      cost: "维修费用为12,400英镑。",
    },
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

  // protects=a mail quoted below the User's own text, with no line that says who wrote it, isn't checked as their words, while a quote they made, one they write on after and one pasted alone are (#5028); fails_when=a claim of somebody else's mail is asked about, or a sentence of the User's is left out
  test("is the quote a mail program made, where it ends the text", () => {
    expect(asked([note(c.own), mailQuote(c.theirs, c.cost)])).toEqual([c.own]);
    expect(asked([note(c.own), mailQuote(c.theirs), mailQuote(c.cost)])).toEqual([c.own]);
    expect(asked([note(c.own), mailQuote(c.theirs)], true)).toContain(c.theirs);
    expect(asked([note(c.own), quote(c.theirs)])).toContain(c.theirs);
    expect(asked([note(c.own), mailQuote(c.theirs), note(c.answer)])).toContain(c.theirs);
    expect(asked([note(c.own), mailQuote(c.theirs), quote(c.cost)])).toContain(c.theirs);
    expect(asked([mailQuote(c.theirs)])).toContain(c.theirs);
    expect(asked([heading("Ferry"), mailQuote(c.theirs)])).toContain(c.theirs);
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

  test("is no thread: a mail quoted in a report that goes on under its own heading", () => {
    const { findings, failed, intro, quotation, log, costs, cost } = c.report;
    const before = [heading(findings), note(failed)];
    const after = [note(log), heading(costs), note(cost)];
    const headers = c.headers.map((each) => note(each));
    for (const quoted of [
      [note(intro), note(quotation)],
      [note(intro), note(c.theirs)],
      [...headers, note(c.theirs)],
      [note(c.rule), ...headers, note(c.theirs)],
    ]) {
      const read = asked([...before, ...quoted, ...after]);
      expect(read).toEqual(expect.arrayContaining([failed, log, cost]));
    }
    expect(asked([...before, note(c.intro), note(c.theirs), ...after])).toContain(c.theirs);
  });

  test("is no thread: what somebody wrote, in quotation marks, with no heading after it", () => {
    const { failed, intro, quotation, log, cost } = c.report;
    const read = asked([note(failed), note(intro), note(quotation), note(log), note(cost)]);
    expect(read).toEqual(expect.arrayContaining([failed, log, cost]));
  });

  test("in a quote block takes only what is quoted", () => {
    const { failed, log, costs, cost } = c.report;
    const after = [note(log), heading(costs), note(cost)];
    expect(asked([note(failed), note(c.intro), quote(c.theirs), ...after])).toEqual([
      failed,
      log,
      costs,
      cost,
    ]);
    expect(asked([note(failed), quote(...c.headers, c.theirs), note(log)])).toEqual([failed, log]);
    expect(asked([note(failed), quote(c.theirs, c.intro), note(log)])).toContain(log);
  });
});
