import { describe, expect, test, vi } from "vitest";
import { matchName, queryWords } from "../../src/renderer/src/matcher";
import {
  type Block,
  type Inline,
  parseInlineMarkdown,
  parseMarkdown,
} from "../../src/shared/markdownParse";
import { quoteInVaultUnits } from "../../src/shared/obsidianQuote";
import { readFrontMatterAliases } from "../../src/shared/obsidianSyntax";
import {
  plainMarkdownQuote,
  readableQuote,
  readableQuoteText,
} from "../../src/shared/readableQuote";

function collectSlices(source: string, blocks: readonly Block[]): string[] {
  const out: string[] = [];
  const walkInlines = (list: readonly Inline[]) => {
    for (const n of list) {
      if (n.kind === "text" || n.kind === "code" || n.kind === "vaultComment") {
        out.push(source.slice(n.start, n.end));
      } else if (n.kind === "vaultEmbed") {
        out.push(source.slice(n.labelStart, n.labelEnd));
      } else if (n.kind === "vaultLink") {
        expect(source.slice(n.rawStart, n.rawEnd)).toMatch(/^\[\[.*\]\]$/);
        walkInlines(n.children);
      } else if (n.kind === "highlight") {
        expect(source.slice(n.rawStart, n.rawEnd)).toMatch(/^==.*==$/);
        walkInlines(n.children);
      } else if ("children" in n) walkInlines(n.children);
    }
  };
  const walkBlocks = (list: readonly Block[]) => {
    for (const b of list) {
      if (b.kind === "heading" || b.kind === "paragraph") walkInlines(b.inlines);
      else if (
        b.kind === "frontMatter" ||
        b.kind === "verbatim" ||
        b.kind === "vaultCommentBlock"
      ) {
        out.push(source.slice(b.start, b.end));
      } else if (b.kind === "quote") {
        if (b.callout?.title) walkInlines(b.callout.title);
        walkBlocks(b.blocks);
      } else if (b.kind === "list") {
        for (const item of b.items) {
          walkInlines(item.inlines);
          walkBlocks(item.children);
        }
      } else if (b.kind === "table") {
        for (const row of [b.head, ...b.rows]) for (const cell of row) walkInlines(cell);
      }
    }
  };
  walkBlocks(blocks);
  return out;
}

const startOf = (inline: Inline) => ("start" in inline ? inline.start : 0);
const endOf = (inline: Inline) => ("end" in inline ? inline.end : 0);

describe("Obsidian vault syntax parser (#576)", () => {
  test("reads front matter aliases in all three Obsidian shapes and Chinese; broken YAML gives []", () => {
    expect(readFrontMatterAliases("---\naliases: Field Handbook\n---\nBody")).toEqual([
      "Field Handbook",
    ]);
    expect(
      readFrontMatterAliases("---\naliases: [One, \"Two, Three\", '季度路线图']\n---\nBody"),
    ).toEqual(["One", "Two, Three", "季度路线图"]);
    expect(
      readFrontMatterAliases("---\nalias:\n  - 核心目标\n  - Launch Brief\n---\nBody"),
    ).toEqual(["核心目标", "Launch Brief"]);
    expect(readFrontMatterAliases("---\ntitle: [unclosed\naliases: [broken\n---\nBody")).toEqual(
      [],
    );
    expect(readFrontMatterAliases("---\n# Weekly review\n---\nBody")).toEqual([]);
  });

  test("reads aliases as YAML writes them, whatever their quotes, comments, case and folding", () => {
    const aliases = (lines: string) => readFrontMatterAliases(`---\n${lines}\n---\nBody`);
    expect(readFrontMatterAliases("\uFEFF---\naliases: Memo\n---\n")).toEqual(["Memo"]);
    expect(aliases("Aliases: Memo")).toEqual(["Memo"]);
    expect(aliases("aliases: Memo # the old name")).toEqual(["Memo"]);
    expect(aliases("aliases: [A, C# notes] # both")).toEqual(["A", "C# notes"]);
    expect(aliases("aliases: # none here\n  - '# 1 choice' # quoted\n  - B")).toEqual([
      "# 1 choice",
      "B",
    ]);
    expect(aliases("aliases: >-\n  A long\n  name\ntitle: x")).toEqual(["A long name"]);
    expect(aliases("aliases: |\n  Memo")).toEqual(["Memo"]);
    expect(aliases("aliases: [[Note]]\nalias:\n  - [[Note]]\n  - Kept")).toEqual(["Kept"]);
    expect(aliases("aliases: [Bob's note, 'Ann''s', Other]")).toEqual([
      "Bob's note",
      "Ann's",
      "Other",
    ]);
    expect(aliases('aliases: ["He said \\"no\\"", B]')).toEqual(['He said "no"', "B"]);
    expect(aliases('aliases: ["never closed, B]')).toEqual([]);
    expect(aliases("aliases: https://example.com/#top")).toEqual(["https://example.com/#top"]);
  });

  test("handles all reviewer edge cases with exact raw start/end slices", () => {
    const nestedEmbed = "- Step one\n  - ![[shot.png]]\n- Step two";
    const b1 = parseMarkdown(nestedEmbed, { vault: true });
    expect(b1).toHaveLength(1);
    expect(b1[0]?.kind).toBe("list");
    expect(collectSlices(nestedEmbed, b1)).toEqual(["Step one", "shot.png", "Step two"]);

    const ruleHeading = "---\n# Weekly review\n---\nBody";
    const b2 = parseMarkdown(ruleHeading, { vault: true });
    expect(b2.map((b) => b.kind)).toEqual(["rule", "heading", "rule", "paragraph"]);
    expect(collectSlices(ruleHeading, b2)).toEqual(["Weekly review", "Body"]);

    const fmAndRules = "---\ntitle: Note\n---\n\n---\n\nMiddle\n\n---";
    const b3 = parseMarkdown(fmAndRules, { vault: true });
    expect(b3.map((b) => b.kind)).toEqual(["frontMatter", "rule", "paragraph", "rule"]);
    expect(collectSlices(fmAndRules, b3)).toEqual(["title: Note", "Middle"]);

    const footnotes = "[^1]: [[Papers/Smith 2020|Smith2020]]\n[^2]: [[Smith]]";
    const b4 = parseMarkdown(footnotes, { vault: true });
    expect(b4[0]?.kind).toBe("paragraph");
    expect(collectSlices(footnotes, b4)).toEqual(["[^1]: ", "Smith2020", "\n", "[^2]: ", "Smith"]);

    const urlWithEquals = "[join](https://meet.example.com/?room=abc==&key=def==)";
    const b5 = parseMarkdown(urlWithEquals, { vault: true });
    const p5 = b5[0];
    expect(p5?.kind === "paragraph" && p5.inlines[0]).toMatchObject({
      kind: "link",
      href: "https://meet.example.com/?room=abc==&key=def==",
    });

    const taskEmbed = "- [ ] ![[shot.png]]";
    const b6 = parseMarkdown(taskEmbed, { vault: true });
    expect(b6[0]?.kind).toBe("list");
    if (b6[0]?.kind === "list") {
      expect(b6[0].items[0]?.checked).toBe(false);
      expect(b6[0].items[0]?.inlines[0]).toMatchObject({ kind: "vaultEmbed", target: "shot.png" });
    }

    const backtickInComment =
      "The plan %%check `x with Bob%% holds and `y` is 3. The yield was 84 percent.";
    const b7 = parseMarkdown(backtickInComment, { vault: true });
    expect(b7[0]?.kind).toBe("paragraph");
    if (b7[0]?.kind === "paragraph") {
      expect(b7[0].inlines.map((n) => n.kind)).toEqual([
        "text",
        "vaultComment",
        "text",
        "code",
        "text",
      ]);
      expect(collectSlices(backtickInComment, b7)).toEqual([
        "The plan ",
        "%%check `x with Bob%%",
        " holds and ",
        "y",
        " is 3. The yield was 84 percent.",
      ]);
    }

    const fenceInComment = "%%\n```ts\nconst hidden = 1;\n%%\n\nVisible after.";
    const b8 = parseMarkdown(fenceInComment, { vault: true });
    expect(b8.map((b) => b.kind)).toEqual(["vaultCommentBlock", "paragraph"]);
    expect(collectSlices(fenceInComment, b8)).toEqual([
      "%%\n```ts\nconst hidden = 1;\n%%",
      "Visible after.",
    ]);
  });

  test("preserves vault syntax inside inline code, fenced code, indented code, and unclosed comments; supports callouts and Chinese", () => {
    const codeSrc = [
      "Inline `[[x]] ==y== %%z%%` stays.",
      "",
      "```md",
      "[[x]] ==y== %%z%%",
      "```",
      "",
      "    [[x]] ==y== %%z%%",
      "",
      "Unclosed %%comment stays plain.",
      "",
      "> [!note] 实施提示",
      "> 正文[[参考资料#预算评估|预算说明]]与==重点交付物==。",
    ].join("\n");
    const blocks = parseMarkdown(codeSrc, { vault: true });
    expect(blocks.map((b) => b.kind)).toEqual([
      "paragraph",
      "verbatim",
      "verbatim",
      "paragraph",
      "quote",
    ]);
    if (blocks[0]?.kind === "paragraph") {
      expect(blocks[0].inlines.map((n) => n.kind)).toEqual(["text", "code", "text"]);
    }
    if (blocks[3]?.kind === "paragraph") {
      expect(blocks[3].inlines).toEqual([
        { kind: "text", start: codeSrc.indexOf("Unclosed"), end: codeSrc.indexOf("plain.") + 6 },
      ]);
    }
    if (blocks[4]?.kind === "quote") {
      expect(blocks[4].callout?.type).toBe("note");
      expect(blocks[4].callout?.title).toHaveLength(1);
    }
    expect(collectSlices(codeSrc, blocks)).toContain("实施提示");
    expect(collectSlices(codeSrc, blocks)).toContain("预算说明");
    expect(collectSlices(codeSrc, blocks)).toContain("重点交付物");
    // Without vault: true, vault syntax is untouched.
    expect(parseInlineMarkdown("[[Note|words]] ==hi== %%c%%")).toEqual([
      { kind: "text", start: 0, end: 27 },
    ]);
  });

  test("readableQuote and quoteInVaultUnits handle vault marks only inside vault notes", () => {
    const raw = "Review the [[People/Alice|Alice Smith]] plan and ==core rule== %%note%%.";
    expect(plainMarkdownQuote(raw, { vault: true })).toBe(
      "Review the Alice Smith plan and core rule %%note%%.",
    );
    expect(plainMarkdownQuote(raw)).toBe(raw);
    expect(readableQuoteText(raw, { markdown: true, vault: true })).toBe(
      "Review the Alice Smith plan and core rule %%note%%.",
    );
    const recovered = quoteInVaultUnits(
      [{ page: 1, text: raw, kind: "section" }],
      "the Alice Smith plan and core rule",
      { lostLigatures: false },
    );
    expect(recovered).toBe("the [[People/Alice|Alice Smith]] plan and ==core rule==");
    // Renderer alias matcher matches English and Chinese aliases without mis-highlighting name.
    const enMatch = matchName(queryWords("Field Handbook"), "Overview", ["Field Handbook"]);
    expect(enMatch).not.toBeNull();
    expect(enMatch?.ranges).toEqual([]);
    const zhMatch = matchName(queryWords("季度路线图"), "项目计划", ["季度路线图", "核心目标"]);
    expect(zhMatch).not.toBeNull();
    expect(zhMatch?.ranges).toEqual([]);
  });

  test("a quote that starts or ends inside a link or a highlight reads as the words the note shows", () => {
    const note = "The [[People/Alice|Alice Smith]] plan was ==light== work, `a == b` or `==`.";
    const read = (quote: string) => {
      const start = note.indexOf(quote);
      return readableQuote(note, [{ start, end: start + quote.length }], "join", {
        markdown: true,
        vault: true,
      });
    };
    expect(read("Smith]] plan was")).toBe("Smith plan was");
    expect(read("The [[People/Alice|Alice")).toBe("The Alice");
    expect(read("plan was ==li")).toBe("plan was li");
    expect(read("light== work")).toBe("light work");
    expect(read("`a == b` or `==`")).toBe("a == b or ==");
    expect(read("People/")).toBe("People/");
  });

  test("a mark no one closes is looked for only to the end of its own text, in any Markdown", () => {
    const paragraphs = (text: string) => Array.from({ length: 2_000 }, () => text).join("\n\n");
    const inputs = {
      "unclosed links": "[[".repeat(20_000),
      "unclosed embeds": "![[".repeat(20_000),
      highlights: "==a==".repeat(20_000),
      "a highlight's marks alone": "=".repeat(40_001),
      "comment marks": "%%".repeat(20_001),
      "links inside links": "[[a ".repeat(2_000).concat("]]".repeat(2_000)),
      "an unclosed bracket in every paragraph": paragraphs("[item without close"),
      "an unclosed mark of each kind in every paragraph": paragraphs("a [b `c ==d %%e [[f ![[g"),
      "a bracket closed in the last paragraph alone": `${paragraphs("[item")}\n\nend]`,
    };
    const indexOf = String.prototype.indexOf;
    for (const [name, input] of Object.entries(inputs)) {
      for (const vault of [true, false]) {
        let read = 0;
        const spy = vi.spyOn(String.prototype, "indexOf").mockImplementation(function (
          this: string,
          needle: string,
          from = 0,
        ) {
          const at = indexOf.call(this, needle, from);
          read += (at < 0 ? this.length : at + needle.length) - from;
          return at;
        });
        try {
          parseMarkdown(input, { vault });
        } finally {
          spy.mockRestore();
        }
        expect(read / input.length, `${name}, vault ${vault}`).toBeLessThan(10);
      }
    }
  });

  test("code and a comment opened in one paragraph never close in the next", () => {
    for (const mark of ["`", "``", "%%"]) {
      const source = `Left ${mark}open\n\n- item ${mark} two\n\nLast ${mark}shut${mark} words`;
      const [left, list, last] = parseMarkdown(source, { vault: true });
      const inlines = [
        left?.kind === "paragraph" ? left.inlines : null,
        list?.kind === "list" ? list.items[0]?.inlines : null,
      ];
      for (const [i, words] of [`Left ${mark}open`, `item ${mark} two`].entries()) {
        const read = inlines[i] ?? [];
        expect(read.every((inline) => inline.kind === "text")).toBe(true);
        expect(read.map((each) => source.slice(startOf(each), endOf(each))).join("")).toBe(words);
      }
      const closed = last?.kind === "paragraph" ? last.inlines.map((inline) => inline.kind) : [];
      expect(closed).toEqual(["text", mark === "%%" ? "vaultComment" : "code", "text"]);
    }
  });

  test("a highlight closes outside code and escapes", () => {
    const source = "==set `a==b` or \\== here== and ==`x==`";
    const [block] = parseMarkdown(source, { vault: true });
    const inlines = block?.kind === "paragraph" ? block.inlines : [];
    expect(inlines.map((inline) => inline.kind)).toEqual(["highlight", "text", "code"]);
    expect(inlines[0]).toMatchObject({ rawEnd: source.indexOf(" and ") });
  });
});
