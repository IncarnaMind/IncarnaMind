import { expect, test } from "vitest";
import { createConversationHeldPages } from "../../src/core/agents/access/conversationHeldPage";
import type { CheckShare } from "../../src/core/answers/checks/judgedOutside";
import { followOnlyLines, matchOnlyLines } from "../../src/core/answers/checks/onlyScope";

const row = {
  blockId: "fees",
  occurrence: 1,
  text: "Fee",
  said: "Fee — Fernway Ltd: £4,000",
  asked: "Fee — £4,000",
};

// protects=an AI that asks to check one row again by the words it was shown for it gets that row; fails_when=a row under a first line that marks no headings is found by its older wording alone, and the call is refused
test.each(["Fee — £4,000", "Fee — Fernway Ltd: £4,000", "Fee"])(
  "a row is found by “%s”",
  (query) => {
    expect(matchOnlyLines([row], [query], false, false, ({ blockId }) => blockId)).toMatchObject({
      ok: true,
      ids: ["fees"],
    });
  },
);

const line = (blockId: string, text: string) => ({ blockId, occurrence: 0, text, said: text });
const byWords = ({ blockId, text }: { blockId: string; text: string }) => `${blockId}:${text}`;
const asked = (lines: readonly ReturnType<typeof line>[], query: string) => {
  const matched = matchOnlyLines(lines, [query], false, false, byWords);
  if (!matched.ok) throw new Error(`Nothing matched ${query}`);
  return matched.scope;
};
const textsOf = (scope: ReturnType<typeof asked>) => scope.narrow.targets.map(({ text }) => text);

// protects=a check of one sentence follows it through edits and never takes in another sentence of its paragraph; fails_when=a neighbour is judged with it, or an edited sentence is lost
test("an asked-for sentence is followed as it is edited, and its neighbours are not", () => {
  const scope = asked([line("a", "Fee 1."), line("a", "Term 2."), line("b", "Rate 3.")], "Fee 1");
  const typedBeside = followOnlyLines(
    [line("a", "Fee 1."), line("a", "Term 2."), line("a", "New 4."), line("b", "Rate 3.")],
    scope,
  );
  expect(textsOf(typedBeside)).toEqual(["Fee 1."]);
  const once = followOnlyLines(
    [line("a", "Fee 5."), line("a", "Term 2."), line("b", "Rate 9.")],
    scope,
  );
  expect(textsOf(once)).toEqual(["Fee 5."]);
  const twice = followOnlyLines([line("a", "Fee 7."), line("a", "Term 2.")], once);
  expect(textsOf(twice)).toEqual(["Fee 7."]);
  expect(textsOf(followOnlyLines([line("a", "Term 2.")], twice))).toEqual([]);
});

// protects=an edit beside the asked-for sentence, or one undone, changes nothing of what is checked; fails_when=its neighbour is judged with it, or the sentence is lost once it reads as it first did
test("an asked-for sentence is told from a neighbour edited with it, and found when an edit is undone", () => {
  const first = [line("a", "Fee 1."), line("a", "Term 2."), line("a", "Rate 3.")];
  const scope = asked(first, "Term 2");
  const both = followOnlyLines(
    [line("a", "Fee 5."), line("a", "Term 6."), line("a", "Rate 3.")],
    scope,
  );
  expect(textsOf(both)).toEqual(["Term 6."]);
  expect(textsOf(followOnlyLines(first, both))).toEqual(["Term 2."]);
  const split = [
    line("a", "Fee 1."),
    line("a", "Term 2"),
    line("a", "in May."),
    line("a", "Rate 3."),
  ];
  expect(textsOf(followOnlyLines(split, scope))).toEqual(["Term 2", "in May."]);
});

// protects=what the AI writes while only some sentences are checked is checked whole; fails_when=its second write is taken for the first, and the call goes on with the old sentences
test("a check of some sentences ends when the AI writes in the Note again", () => {
  const scope = asked([line("a", "Fee 1.")], "Fee 1");
  const share = {} as CheckShare;
  const held = createConversationHeldPages();
  held.keepOnly("note", { share, scope, writes: 1 });
  expect(held.goingOnly("note", share, 1, undefined)).toBe(scope);
  expect(held.goingOnly("note", share, 2, undefined)).toBeUndefined();
});
