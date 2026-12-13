import { describe, expect, it } from "vitest";
import { splitRulesAtParagraphs } from "../../src/core/agents/checkRulesPaging";

const BOUND_BYTES = 3_000;
const fits = (result: object): boolean =>
  Buffer.byteLength(JSON.stringify(result), "utf8") <= BOUND_BYTES;

describe("check rules split at paragraphs (#4339)", () => {
  // protects=Part 1 carries the held results' facts beside its rules and stays inside the bound; fails_when=parts are sized with the last part's message only
  it("sizes Part 1 with what only Part 1 carries", () => {
    const rules = Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}: ${"x".repeat(200)}`).join(
      "\n",
    );
    const facts = "IncarnaMind holds 8 results of this check. ".repeat(15);
    const build = (how: string, part: number, total: number) => ({
      how,
      more: `${part === 1 ? facts : ""}Part ${part} of ${total} of the rules.`,
    });
    const parts = splitRulesAtParagraphs(rules, build, fits);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("\n")).toBe(rules);
    for (const [index, part] of parts.entries()) {
      expect(fits(build(part, index + 1, parts.length))).toBe(true);
    }
  });
});
