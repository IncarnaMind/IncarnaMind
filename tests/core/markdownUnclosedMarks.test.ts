import { describe, expect, it } from "vitest";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { type Block, type Inline, parseMarkdown } from "../../src/shared/markdownParse";

const wordsOf = (source: string, inlines: readonly Inline[]): string =>
  inlines
    .map((each) =>
      each.kind === "text"
        ? source.slice(each.start, each.end)
        : "children" in each
          ? wordsOf(source, each.children)
          : "",
    )
    .join("");

describe("a Markdown file of marks that nothing closes", () => {
  // Reading the rest of the line again for each mark takes minutes at this size.
  it.each(["*a ", "**a ", "_a ", "~~a ", "<a ", "![](", "[a]( "])(
    "is read in one pass: %s",
    (mark) => {
      const source = mark.repeat(100_000);
      const [block, ...more] = parseMarkdown(source);
      expect(more).toEqual([]);
      if (block?.kind !== "paragraph") throw new Error("not a paragraph");
      expect(wordsOf(source, block.inlines)).toBe(source.trimEnd());
    },
  );

  it("still closes the marks that have an end", () => {
    const source = "*a **b** c* d ~~e~~ [f](https://example.com/a_(b)) g_h_i";
    expect(parseMarkdown(source)).toMatchObject([
      {
        kind: "paragraph",
        inlines: [
          { kind: "em", children: [{ kind: "text" }, { kind: "strong" }, { kind: "text" }] },
          { kind: "text" },
          { kind: "strike" },
          { kind: "text" },
          { kind: "link", href: "https://example.com/a_(b)" },
          { kind: "text" },
        ],
      },
    ]);
  });

  it("keeps an address, or another link, in a link's words from being a link of its own", () => {
    for (const words of [
      "https://bank.example",
      "<https://bank.example>",
      "[bank](https://b.example)",
    ])
      expect(parseMarkdown(`[${words}](https://elsewhere.example)`)).toMatchObject([
        {
          inlines: [
            { kind: "link", href: "https://elsewhere.example", children: [{ kind: "text" }] },
          ],
        },
      ]);
  });

  it("reads what is nested too deeply as words", () => {
    const source = `${">".repeat(100_000)} deep`;
    let block: Block | undefined = parseMarkdown(source)[0];
    let depth = 0;
    for (; block?.kind === "quote"; depth++) block = block.blocks[0];
    expect(depth).toBeGreaterThanOrEqual(100);
    if (block?.kind !== "paragraph") throw new Error("not a paragraph");
    expect(wordsOf(source, block.inlines)).toMatch(/> deep$/);
  });
});

describe("the same file as the core reads it, for an AI's reply and for a check", () => {
  it.each(["*a_ ", "**a ", "[", "![](", "\\(", "> ", "# "])(
    "reads what nothing closes in one pass: %s",
    (mark) => {
      const words = JSON.stringify(markdownToBlocks(`${mark.repeat(100_000)}deep`));
      expect(words).toContain("deep");
    },
  );

  it("ends a table whose rows leave out far more cells than they hold", () => {
    const source = `${"|a".repeat(500)}\n${"|-".repeat(500)}\n${"|b\n".repeat(400)}`;
    expect(JSON.stringify(markdownToBlocks(source)).length).toBeLessThan(5_000_000);
  });

  it("still fills in the few cells a row leaves out", () => {
    const [table] = markdownToBlocks("|a|b|\n|-|-|\n|c|\n");
    expect(JSON.stringify(table).match(/"tableCell"/g)).toHaveLength(2);
  });
});
