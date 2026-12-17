/**
 * The reply on the files path loses only text with the exact shape of a tag the AI is told to
 * write; a lookalike stays as written, and removing a real tag never turns the rest of its line
 * into another block nor takes other words with it (#4392).
 */
import { describe, expect, it } from "vitest";
import { stripRawHandlesFromReply } from "../../src/core/agents/conversationFilesPrompt";
import { rewriteInlineQuoteTags } from "../../src/core/agents/inlineCitations";
import { markdownToBlocks } from "../../src/core/answers/markdown";

const shapes = (reply: string): string[] => {
  const out: string[] = [];
  const walk = (nodes: readonly { type?: string; content?: readonly unknown[] }[]) => {
    for (const node of nodes) {
      out.push(node.type ?? "");
      if (node.content) walk(node.content as { type?: string; content?: readonly unknown[] }[]);
    }
  };
  walk(markdownToBlocks(reply));
  return out.filter((type) => type !== "text");
};

describe("tags next to other text in the reply on the files path (#4392)", () => {
  const lookalikes: readonly string[] = [
    "Share [:3.5 of total] rose.",
    "See [:1.2] here.",
    "Needs [cite: needed] here.",
    "Short [cite:abc] tag.",
    "Share \\[:3.5 of total] rose.",
    "See \\[:1.2] here.",
    "Needs \\[cite: needed] here.",
    "Text [:12.3ab\\] here and more",
    "Text [cite:x\\] here and more",
  ];

  it.each(lookalikes)("keeps a lookalike as written: %s", (reply) => {
    expect(stripRawHandlesFromReply(reply, true)).toBe(reply);
  });

  const realTags: readonly [string, string][] = [
    ["Real [:12.3ab] tag.", "Real tag."],
    ["Real \\[:12.3ab] tag.", "Real tag."],
    ["Minted [cite:abcd1234] tag.", "Minted tag."],
    ["Legacy [cite:abcde.2] tag.", "Legacy tag."],
    ["Quote [cite:p1: the harbour] tag.", "Quote tag."],
  ];

  it.each(realTags)("removes a real tag that points at nothing: %s", (reply, expected) => {
    expect(stripRawHandlesFromReply(reply, true)).toBe(expected);
  });

  const lineStarts: readonly { reply: string; expected: string; blocks: readonly string[] }[] = [
    {
      reply: "- [:12.3ab] ```js",
      expected: "- \\```js",
      blocks: ["bulletList", "listItem", "paragraph"],
    },
    {
      reply: "> [:12.3ab] ```js",
      expected: "> \\```js",
      blocks: ["blockquote", "paragraph"],
    },
    { reply: "[:12.3ab] - text", expected: "\\- text", blocks: ["paragraph"] },
    { reply: "[:12.3ab] 1. text", expected: "1\\. text", blocks: ["paragraph"] },
    { reply: "[:12.3ab] # text", expected: "\\# text", blocks: ["paragraph"] },
    { reply: "[:12.3ab] > text", expected: "\\> text", blocks: ["paragraph"] },
    {
      reply: "- item\n  [:12.3ab] - nested",
      expected: "- item\n  \\- nested",
      blocks: ["bulletList", "listItem", "paragraph", "hardBreak"],
    },
    { reply: "[:12.3ab]     text", expected: "text", blocks: ["paragraph"] },
    { reply: "[cite:abcd1234] ---", expected: "\\---", blocks: ["paragraph"] },
    {
      reply: "The law:\n\n[:12.3ab] $$\nE = mc^2\n$$\nSo mass is energy.",
      expected: "The law:\n\n$$\nE = mc^2\n$$\nSo mass is energy.",
      blocks: ["paragraph", "blockMath", "paragraph"],
    },
    {
      reply: "[:12.3ab] $$E = mc^2$$",
      expected: "$$E = mc^2$$",
      blocks: ["blockMath"],
    },
    {
      reply: "> [:12.3ab] ```js\n> const a = 1;\n> ```\n\nAfter words here.",
      expected: "> ```js\n> const a = 1;\n> ```\n\nAfter words here.",
      blocks: ["blockquote", "codeBlock", "paragraph"],
    },
    {
      reply: "[:12.3ab] ```js\nconst a = 1;\n```\nAfter words here.",
      expected: "```js\nconst a = 1;\n```\nAfter words here.",
      blocks: ["codeBlock", "paragraph"],
    },
  ];

  it.each(lineStarts)(
    "keeps the rest of the line as text when a tag starts it: $reply",
    ({ reply, expected, blocks }) => {
      const out = stripRawHandlesFromReply(reply, true);
      expect(out).toBe(expected);
      expect(shapes(out)).toEqual(blocks);
    },
  );
});

describe("tags at a line's start in a Note write or a deck change (#4392)", () => {
  // Slide text and a rewritten paragraph keep the written line, so an escape would show.
  it.each([
    ["[:1.1fc] > 17 boats in winter", "> 17 boats in winter"],
    ["[:1.1fc] # of boats", "# of boats"],
    ["[:1.1fc] - 17 boats", "- 17 boats"],
    ["[:1.1fc] $$ x", "$$ x"],
  ])("adds no backslash: %s", (written, expected) => {
    expect(rewriteInlineQuoteTags([written], () => null)).toEqual([expected]);
  });
});
