// #892: the Answer follows the Question's language, and quoted words are never a translation.
import { describe, expect, test } from "vitest";
import { documentInstructions } from "../../src/core/answers/prompt";

describe("The instructions on quotation marks", () => {
  test("words in quotation marks stay in the Document's language, a translation after them", () => {
    const system = documentInstructions("tools", { total: 1, names: ["Tides"] });

    expect(system).toContain("in its own language");
    expect(system).toContain("never a translation of them: that goes after the closing mark");
  });
});
