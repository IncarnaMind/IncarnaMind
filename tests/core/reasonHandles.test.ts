import { describe, expect, test } from "vitest";
import { reasonWithoutHandles } from "../../src/core/agents/reasonHandles";

const NAMES: Record<string, string> = {
  "[:1.3ao]": "Event file",
  "[:1.3iv]": "Event file",
  "[:2.1bc]": "Letter",
  "[cite:abcd2345]": "活动档案",
  "[:4.1zh]": "活动档案",
};
const read = (reason: string) => reasonWithoutHandles(reason, (tag) => NAMES[tag] ?? null);

// protects=the reason on a check's card, and in a Word comment, reads as a sentence with none of the handles only the AI knows; fails_when=a handle, or the empty brackets round one, stays, words with none change, or "is supported by" is left with nothing after it
describe("a verdict's reason", () => {
  test.each([
    ["the £4,000 fee is stated correctly ([:1.3ao]).", "the £4,000 fee is stated correctly."],
    ["The fee is £4,000 [:1.3ao], not £4,500 [:2.1bc].", "The fee is £4,000, not £4,500."],
    [
      "The fee is right ([:1.3ao], [:1.3iv]) and so is the start.",
      "The fee is right and so is the start.",
    ],
    ["The fee is £4,000 (page 2, [:1.3ao]).", "The fee is £4,000 (page 2)."],
    ["The fee [:1.3ao] is £4,000. [:1.3iv]", "The fee is £4,000."],
    ["The fee is right, [:1.3ao], and so is the start.", "The fee is right, and so is the start."],
    ["费用为4000元（[:4.1zh]）。", "费用为4000元。"],
    ["费用为4000元[cite:abcd2345]，不是4500元[:4.1zh]。", "费用为4000元，不是4500元。"],
    ["档案中的证据[:4.1zh]显示费用为4000元。", "档案中的证据显示费用为4000元。"],
  ])("loses the handles it cites with: %s", (reason, kept) => {
    expect(read(reason)).toBe(kept);
  });

  test.each([
    ["the £4,000 fee is supported by [:1.3iv].", "the £4,000 fee is supported by “Event file”."],
    ["The fee is backed by [:1.3ao] and [:2.1bc].", "The fee is backed by “Event file”, “Letter”."],
    ["The fee is backed by [:1.3ao] and [:1.3iv].", "The fee is backed by “Event file”."],
    ["[:1.3ao] says the fee is £4,000.", "“Event file” says the fee is £4,000."],
    ["The fee is right (see [:1.3ao]).", "The fee is right (see “Event file”)."],
    ["费用由[:4.1zh]支持。", "费用由“活动档案”支持。"],
    ["根据[cite:abcd2345]，费用为4000元。", "根据“活动档案”，费用为4000元。"],
    ["[:4.1zh]显示费用为4000元。", "“活动档案”显示费用为4000元。"],
  ])("names the Document where its words lean on the handle: %s", (reason, kept) => {
    expect(read(reason)).toBe(kept);
  });

  test.each([
    ["the £4,000 fee is supported by [:9.9zz].", "the £4,000 fee is supported by the source."],
    ["费用由[:9.9zz]支持。", "费用由来源支持。"],
    ["The fee is £4,000 (3 March) in the file’s [draft] table.", undefined],
    ["费用为4000元（含税）。", undefined],
  ])("with no name to give, or no handle: %s", (reason, kept) => {
    expect(read(reason)).toBe(kept ?? reason);
  });

  test("of nothing but a handle is no reason", () => {
    expect(read("[:1.3ao]")).toBe("");
  });
});
