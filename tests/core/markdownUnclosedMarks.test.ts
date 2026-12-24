import { describe, expect, it } from "vitest";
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
