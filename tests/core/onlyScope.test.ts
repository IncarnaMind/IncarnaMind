import { expect, test } from "vitest";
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
    byWords,
  );
  expect(textsOf(typedBeside)).toEqual(["Fee 1."]);
  const once = followOnlyLines(
    [line("a", "Fee 5."), line("a", "Term 2."), line("b", "Rate 9.")],
    scope,
    byWords,
  );
  expect(textsOf(once)).toEqual(["Fee 5."]);
  const twice = followOnlyLines([line("a", "Fee 7."), line("a", "Term 2.")], once, byWords);
  expect(textsOf(twice)).toEqual(["Fee 7."]);
  expect(textsOf(followOnlyLines([line("a", "Term 2.")], twice, byWords))).toEqual([]);
});
