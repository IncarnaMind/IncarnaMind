import { expect, test } from "vitest";
import { matchOnlyLines } from "../../src/core/answers/checks/onlyScope";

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
