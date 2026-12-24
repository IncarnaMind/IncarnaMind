import { describe, expect, test } from "vitest";
import { CITATION_NODE, type Citation, type NoteCitation } from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import { createIncrementalReplyParser } from "../../src/shared/incrementalReplyBlocks";
import { replyBlocks } from "../../src/shared/replyBlocks";

const citation = (quote: string): Citation => ({
  passageId: `passage-${quote.length}`,
  documentId: "document-1",
  documentName: "Ferry interview 1",
  contentHash: "hash",
  pageFrom: 1,
  pageTo: 1,
  location: null,
  quote,
  check: "found",
  checkReason: null,
});

const cited = (token: string, quote: string): NoteCitation => ({
  token,
  documentName: "Ferry interview 1",
  quote,
  citation: citation(quote),
});

const inline = (blocks: readonly NodeJSON[]): NodeJSON[] =>
  blocks.flatMap((block) => (block.content ? inline(block.content) : [block]));

describe("a reply's Citations, as a Note holds them (#3765)", () => {
  test("each token IncarnaMind gave is the Note's Citation, kept with the word before it", () => {
    const blocks = replyBlocks("The ferry runs late. [cite:abc12345] It waits [cite:def67890].", [
      cited("abc12345", "runs late"),
      cited("def67890", "waits"),
    ]);
    const parts = inline(blocks);
    const citations = parts.filter((part) => part.type === CITATION_NODE);
    expect(citations.map((part) => part.attrs?.quote)).toEqual(["runs late", "waits"]);
    expect(
      parts.map((part) => (part.type === CITATION_NODE ? "[c]" : (part.text ?? ""))).join(""),
    ).toBe("The ferry runs late[c]. It waits[c].");
  });

  test("a token it didn't give, and a footnote the AI wrote, are no Citation", () => {
    const parts = inline(replyBlocks("Late [cite:zzz99999] and [^1] noted.", []));
    expect(parts.some((part) => part.type === CITATION_NODE)).toBe(false);
    expect(parts.map((part) => part.text ?? "").join("")).toContain("^1");
  });

  test("keeps literal [cite:...] text verbatim inside inline code spans and fenced code blocks", () => {
    const c = cited("abc12345", "runs late");
    const markdown = [
      "Use `[cite:deadbeef]` and `[cite:abc12345]` in prose [cite:abc12345].",
      "",
      "```txt",
      "Example [cite:deadbeef] and [cite:abc12345]",
      "```",
      "",
      "中文行内代码 `[cite:deadbeef]` 保持原样[cite:abc12345]。",
    ].join("\n");
    const blocks = replyBlocks(markdown, [c]);
    const parts = inline(blocks);
    expect(parts.filter((part) => part.type === CITATION_NODE)).toHaveLength(2);

    const codeText = parts
      .filter((part) => part.marks?.some((m) => m.type === "code"))
      .map((part) => part.text);
    expect(codeText).toEqual(["[cite:deadbeef]", "[cite:abc12345]", "[cite:deadbeef]"]);

    const codeBlock = blocks.find((block) => block.type === "codeBlock");
    expect(codeBlock?.content?.[0]?.text).toBe("Example [cite:deadbeef] and [cite:abc12345]");
  });

  test("incremental parser matches replyBlocks across streaming chunks and a 500-row table", () => {
    const c1 = cited("s1", "runs late");
    const c2 = cited("s2", "waits");
    const final1 = cited("a1b2c3d4", "runs late");
    const final2 = cited("e5f6g7h8", "waits");

    const rows = Array.from(
      { length: 500 },
      (_, idx) =>
        `| Row ${idx + 1} | Harborview ${idx + 1} | 青湾记录 ${idx + 1} | Value ${(idx + 1) * 10} ${idx % 50 === 0 ? "[cite:s1]" : ""} |`,
    );
    const full = [
      "# Summary",
      "",
      "Intro paragraph with `[cite:deadbeef]` and [cite:s1].",
      "",
      "> Quoted note with [cite:s2].",
      "",
      "- First item",
      "- Second item",
      "",
      "```ts",
      "const tag = '[cite:deadbeef]';",
      "```",
      "",
      "| Item | Depot | Note | Metric |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
      "Closing line [cite:s2].",
    ].join("\n");

    expect(full.length).toBeGreaterThan(25_000);
    const parser = createIncrementalReplyParser();
    const streamingCitations = [c1, c2];

    // Check exact parity at varied mid-line, mid-row, mid-fence, and end-of-row boundaries.
    const checkpoints = [
      5,
      12,
      45,
      90,
      130,
      180,
      240,
      full.indexOf("| --- |") + 10,
      full.indexOf("| Row 1 |"),
      full.indexOf("| Row 1 |") + 12,
      full.indexOf("| Row 2 |"),
      full.indexOf("| Row 50 |") + 20,
      full.indexOf("| Row 250 |"),
      full.indexOf("| Row 500 |"),
      full.indexOf("Closing line") + 5,
      full.length,
    ].filter((n) => n > 0);

    for (const cut of checkpoints) {
      const prefix = full.slice(0, cut);
      expect(parser.update(prefix, streamingCitations, true)).toEqual(
        replyBlocks(prefix, streamingCitations, { streaming: true }),
      );
    }

    // Landing replaces preview tokens with persisted tokens and matches replyBlocks exactly.
    const landedText = full
      .replaceAll("[cite:s1]", "[cite:a1b2c3d4]")
      .replaceAll("[cite:s2]", "[cite:e5f6g7h8]");
    expect(parser.update(landedText, [final1, final2], false)).toEqual(
      replyBlocks(landedText, [final1, final2]),
    );
  });

  test("incremental parser matches replyBlocks on every prefix when lists, checklists or quotes meet fences or lists", () => {
    const cases = [
      "Steps:\n1. Install it\n```bash\nnpm i\n\nnpm run x\n```\nDone.",
      "> Note\n```bash\nnpm i\n\nnpm run x\n```\nDone.",
      "> Quoted intro\n1. First item\n\n2. Second item\n\nAfter list.",
      "1. First\n\n2. ```bash\n   npm i\n\n   npm run x\n   ```\nDone.",
      "To do:\n- plain\n- [ ] Send **it**\n  - [x] Ask\n\n- [x] Book\n\n- [x](https://a.example)\nDone.",
      "> Lead\n> More\n1. Step one\n```bash\na\n\nb\n```\nEnd.",
    ];
    for (const sample of cases) {
      const parser = createIncrementalReplyParser();
      for (let len = 1; len <= sample.length; len++) {
        const prefix = sample.slice(0, len);
        expect(parser.update(prefix, [], true), `streaming len=${len} in ${sample}`).toEqual(
          replyBlocks(prefix, [], { streaming: true }),
        );
      }
      expect(parser.update(sample, [], false), `landed ${sample}`).toEqual(replyBlocks(sample, []));
    }
  });
});
