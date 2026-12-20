// #892: the Answer follows the Question's language, and quoted words are never a translation.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  documentInstructions,
  mindInstructions,
  skillSetsLanguage,
} from "../../src/core/answers/prompt";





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


describe("A Skill that names a language (#1273)", () => {
  test.each([
    "Write the summary in French.",
    "Answer in the language of the contract.",
    "Reply in English whatever the Question says.",
    "用中文写摘要。",
    "Respond in Japanese.",
  ])("is read as one: %s", (instructions) => {
    expect(skillSetsLanguage(instructions)).toBe(true);
  });

  test.each([
    "Summarize the tides in three bullet points.",
    "Cite every figure with its page.",
    "Write in the language the Question is written in, even when the Documents are in another language.",
    "Write it in the language of the Question, and translate the headings too.",
    "Answer in the Question's language.",
    "",
  ])("and one that names none is not: %s", (instructions) => {
    expect(skillSetsLanguage(instructions)).toBe(false);
  });
});

describe("The built-in Skills (#1273)", () => {
  const names = readdirSync("resources/skills");

  test.each(names)("%s names no language but the Question's, so it gets the note", (name) => {
    const instructions = readFileSync(`resources/skills/${name}/SKILL.md`, "utf8");
    expect(skillSetsLanguage(instructions)).toBe(false);
  });
});
