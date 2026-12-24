import { expect, test } from "vitest";
import { reasonWithoutHandles } from "../../src/core/agents/reasonHandles";

const NAMES: Record<string, string> = {
  "[:1.3ao]": "Event file",
  "[:1.3iv]": "Event file",
  "[:2.1bc]": "Letter",
  "[:4.1zh]": "活动档案",
  "[cite:abcd2345]": "合同",
};

// protects=the reason on a check's card, and in a Word comment, names the Documents it rests on and holds none of the handles only the AI knows; fails_when=a handle stays, its brackets are doubled or left empty, or a reason with none changes
test.each([
  ["The fee is supported by [:1.3iv].", "The fee is supported by (“Event file”)."],
  ["The fee is stated correctly ([:1.3ao]).", "The fee is stated correctly (“Event file”)."],
  ["The fee is right [:1.3ao], [:1.3iv][:2.1bc].", "The fee is right (“Event file”, “Letter”)."],
  ["The fee is stated correctly ([:9.9zz]).", "The fee is stated correctly."],
  ["费用由[:4.1zh]支持。", "费用由（“活动档案”）支持。"],
  ["费用正确（[:4.1zh]、[cite:abcd2345]）。", "费用正确（“活动档案”、“合同”）。"],
  ["费用正确（[:9.9zz]）。", "费用正确。"],
  ["The fee (£4,000) is in the [draft] table.", "The fee (£4,000) is in the [draft] table."],
])("%s", (reason, read) => {
  expect(reasonWithoutHandles(reason, (handle) => NAMES[handle] ?? null)).toBe(read);
});

// protects=a reason of any shape is read in the time its length takes; fails_when=a long run of spaces holds the core for minutes
test("a long run of spaces is read at once", () => {
  const reason = `The fee${" ".repeat(400_000)}is right.`;
  expect(reasonWithoutHandles(reason, () => null)).toBe(reason);
});
