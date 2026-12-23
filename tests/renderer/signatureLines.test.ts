import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { paragraphsOf } from "../../src/renderer/src/editor/signatureLines";
import { withoutWraps } from "../../src/renderer/src/editor/wrappedPaste";

const mail = (name: string) =>
  paragraphsOf(
    withoutWraps(readFileSync(join(__dirname, "../fixtures/pasted", `${name}.txt`), "utf8")),
  );
const together = (text: string) => paragraphsOf(text).filter((lines) => lines.length > 1);

// protects=a pasted mail's signature is one paragraph of several lines, as it was, and its greeting, sentences, list and quote are each their own (#5028); fails_when=the name and the post under it are set apart, or a line of the mail runs together with another
test("a mail's signature stays together and nothing else does", () => {
  const en = mail("mail-plain-en");
  expect(en.filter((lines) => lines.length > 1)).toEqual([
    ["Best regards,", "Jo Lindqvist", "Communications Manager"],
  ]);
  expect(en).toContainEqual(["Dear Ms Okafor,"]);
  expect(en).toContainEqual(["- a single ticket rose to EUR 4.20"]);
  const zh = mail("mail-plain-zh");
  expect(zh.filter((lines) => lines.length > 1)).toEqual([
    ["此致", "敬礼"],
    ["林乔", "港务局 宣传经理"],
  ]);
  expect(zh).toContainEqual(["李女士，您好："]);
});

test.each([
  "14 Quay Street\nHarbour Town\nHT1 4AB\nUnited Kingdom",
  "Harbour Office Inc.\n14 Quay St.\nPortland, ME 04101",
  "港口路14号\n海港市\n邮编 100000",
  "Jo Lindqvist\nCommunications Manager\njo@harbour.example",
  "林乔\n宣传经理\n电话：010-5555 0199",
  "Kind regards,\nJo",
  "祝好\n林乔",
  "--\nJo Lindqvist\nHarbour Office",
])("%j is one paragraph", (text) => {
  expect(paragraphsOf(text)).toEqual([text.split("\n")]);
});

// protects=lines that are each something of their own stay paragraphs, so that each is read and checked by itself; fails_when=a list of names, sentences, rows or links is run together
test.each([
  "Ada Okafor\nJo Lindqvist\nLin Qiao",
  "林乔\n王海\n李明",
  "Buy rope\nCall the harbour office\nBook the ferry",
  "The ferry carried 218,600 passengers.\nIt ran on 341 days.",
  "2025年渡轮共运送乘客218,600人次。\n全年运营341天。",
  "https://a.example/one\nhttps://a.example/two",
  "jo@harbour.example\nada@harbour.example",
  "2024\t195,200\t338\n2025\t218,600\t341",
  "1. Tickets\n2. Boats",
  "一、票价\n二、航班",
])("%j stays its lines", (text) => {
  expect(together(text)).toEqual([]);
  expect(paragraphsOf(text).flat()).toEqual(text.split("\n"));
});

test("no line is lost, and an empty line stands for none", () => {
  expect(paragraphsOf("One.\n\n\nTwo.")).toEqual([["One."], ["Two."]]);
  expect(paragraphsOf("\nOne.")).toEqual([[""], ["One."]]);
  expect(paragraphsOf("")).toEqual([[""]]);
  expect(paragraphsOf("A\n".repeat(200_000))).toHaveLength(200_000);
});
