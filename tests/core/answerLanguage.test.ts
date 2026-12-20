// #892: the Answer follows the Question's language, and quoted words are never a translation.
import { describe, expect, test } from "vitest";
import { documentInstructions, mindInstructions } from "../../src/core/answers/prompt";

describe("The instructions on quotation marks and on what goes into a Mind", () => {
  test("words in quotation marks stay in the Document's language, a translation after them, and a Mind gets the same rules", () => {
    const system = documentInstructions("tools", { total: 1, names: ["Tides"] });

    expect(system).toContain("in its own language");
    expect(system).toContain("never a translation of them: that goes after the closing mark");
    expect(mindInstructions(true)).toContain(
      "the same rules as your replies: the language of the Question, and quotation marks only around a Document's own words",
    );
  });
});
