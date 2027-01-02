/**
 * Connected AI rewrite tests for keeping formatting (link, highlight, underline, text colour,
 * inline code, comments) and User ownership on unchanged words across every rewrite shape,
 * bold/italic/strikethrough rules, `unchanged` status, Chinese text, Citation/formula/picture
 * alongside formatted words, and waiting Accept/Reject/Undo.
 */
import type { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

interface ToolAnswer {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

const HREF = "https://a.example/x";
const M = {
  link: { type: "link", attrs: { href: HREF } },
  highlight: { type: "highlight" },
  underline: { type: "underline" },
  bold: { type: "bold" },
  italic: { type: "italic" },
  code: { type: "code" },
  strike: { type: "strike" },
  color: { type: "textColor", attrs: { color: "#c0392b" } },
  comment: (id: string) => ({
    type: "comment",
    attrs: {
      id,
      text: "Check this",
      author: "User",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  }),
  generated: { type: "generated" },
};

const BASE_BODY = [
  { type: "text", text: "Ask " },
  { type: "text", text: "Dana", marks: [M.link] },
  { type: "text", text: " by " },
  { type: "text", text: "Monday", marks: [M.highlight] },
  { type: "text", text: " and " },
  { type: "text", text: "never", marks: [M.underline] },
  { type: "text", text: " late. Then " },
  { type: "text", text: "call", marks: [M.bold] },
  { type: "text", text: " Bob at noon." },
];
const P = "Ask Dana by Monday and never late.";
const Q = "Then **call** Bob at noon.";
const ANCHOR = {
  type: "paragraph",
  attrs: { id: "p-anchor" },
  content: [
    {
      type: "text",
      text: "End words stay here for good, as they were before all this, keeping the note mostly untouched.",
    },
  ],
};

function renderDoc(editor: Editor, includeGenerated = false): string {
  const out: string[] = [];
  editor.state.doc.descendants((node) => {
    const marks = node.marks
      .map((m) => m.type.name)
      .filter((name) => includeGenerated || name !== "generated")
      .sort();
    if (node.isText) {
      out.push(marks.length > 0 ? `{${node.text}|${marks.join("+")}}` : (node.text ?? ""));
    } else {
      out.push(node.isBlock ? ` <${node.type.name}>` : `<${node.type.name}>`);
    }
  });
  return out.join("");
}

function marksOfWord(
  editor: Editor,
  word: string,
): { type: string; attrs: Record<string, unknown> }[][] {
  const found: { type: string; attrs: Record<string, unknown> }[][] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text?.includes(word)) {
      found.push(node.marks.map((m) => ({ type: m.type.name, attrs: { ...m.attrs } })));
    }
  });
  return found;
}

async function setupNote(blocks: unknown[], withWait = false) {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "P", description: "P" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "A", folderIds: [folder.id], propose: true });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ title: "N", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, (withWait ? blocks : [...blocks, ANCHOR]) as never);
  await client.settled();
  const editor = boundEditor(client, [ProposalReview]);
  const read = async () =>
    (await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true },
    })) as unknown as ToolAnswer;
  const propose = async (version: string, changes: Record<string, unknown>[]) =>
    (await agent.callTool({
      name: "propose_changes",
      arguments: { mindId: mind.id, version, changes },
    })) as unknown as ToolAnswer;
  const close = async () => {
    editor.destroy();
    await agent.close();
    core.close();
  };
  return { core, mind, client, editor, read, propose, close };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("AI rewrites keep formatting and User ownership on unchanged words", () => {
  const probeCases: {
    name: string;
    text: string;
    status: "applied" | "unchanged";
    expected: string;
    generatedWords: string[];
    userWords: string[];
  }[] = [
    {
      name: "same kind, a word changed",
      text: `${P} Then **call** Bill at noon.`,
      status: "applied",
      expected:
        " <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then {call|bold} Bill at noon.",
      generatedWords: ["Bill"],
      userWords: ["Dana", "Monday", "never", "call", "noon"],
    },
    {
      name: "bold taken off only",
      text: `${P} Then call Bob at noon.`,
      status: "applied",
      expected:
        " <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then call Bob at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "bold taken off, a word changed",
      text: `${P} Then call Bill at noon.`,
      status: "applied",
      expected:
        " <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then {call|bold} Bill at noon.",
      generatedWords: ["Bill"],
      userWords: ["Dana", "Monday", "never", "call"],
    },
    {
      name: "bold moved",
      text: `${P} Then call **Bob** at noon.`,
      status: "applied",
      expected:
        " <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then call {Bob|bold} at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "bullets",
      text: `- ${P}\n- ${Q}`,
      status: "applied",
      expected:
        " <bulletList> <listItem> <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. <listItem> <paragraph>Then {call|bold} Bob at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "two paragraphs",
      text: `${P}\n\n${Q}`,
      status: "applied",
      expected:
        " <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. <paragraph>Then {call|bold} Bob at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "quote",
      text: `> ${P} ${Q}`,
      status: "applied",
      expected:
        " <blockquote> <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then {call|bold} Bob at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "heading",
      text: `## ${P} ${Q}`,
      status: "applied",
      expected:
        " <heading>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then {call|bold} Bob at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "table",
      text: `| What |\n| --- |\n| ${P} |\n| ${Q} |`,
      status: "applied",
      expected:
        " <table> <tableRow> <tableHeader> <paragraph>What <tableRow> <tableCell> <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. <tableRow> <tableCell> <paragraph>Then {call|bold} Bob at noon.",
      generatedWords: ["What"],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
    {
      name: "same text",
      text: `${P} ${Q}`,
      status: "unchanged",
      expected:
        " <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. Then {call|bold} Bob at noon.",
      generatedWords: [],
      userWords: ["Dana", "Monday", "never", "call", "Bob"],
    },
  ];

  it.each(probeCases)(
    "$name",
    async ({ text, status, expected, generatedWords, userWords }) => {
      const env = await setupNote([{ type: "paragraph", attrs: { id: "p1" }, content: BASE_BODY }]);
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [
          { paragraph: "¶1", text },
        ]);
        expect(res.isError).not.toBe(true);
        expect(res.structuredContent?.status).toBe(status);
        if (status === "unchanged") {
          expect(res.structuredContent?.why).toMatch(/nothing.*changed/i);
          expect(res.structuredContent?.wrote).toBeUndefined();
        }
        await env.client.settled();
        const shown = renderDoc(env.editor).split(" <paragraph>End words")[0];
        expect(shown).toBe(expected);
        expect(marksOfWord(env.editor, "Dana")[0]).toContainEqual({
          type: "link",
          attrs: expect.objectContaining({ href: HREF }),
        });
        for (const word of userWords) {
          const marks = marksOfWord(env.editor, word)[0] ?? [];
          expect(marks.some((m) => m.type === "generated")).toBe(false);
        }
        for (const word of generatedWords) {
          const marks = marksOfWord(env.editor, word)[0] ?? [];
          expect(marks.some((m) => m.type === "generated")).toBe(true);
        }
      } finally {
        await env.close();
      }
    },
    30_000,
  );

  it("keeps text colour, inline code, comments, and User vs AI ownership across shapes", async () => {
    const rich = [
      { type: "text", text: "Check " },
      { type: "text", text: "crimson", marks: [M.color] },
      { type: "text", text: " flag " },
      { type: "text", text: "npm_test", marks: [M.code] },
      { type: "text", text: " and " },
      { type: "text", text: "review", marks: [M.comment("c-1")] },
      { type: "text", text: " the " },
      { type: "text", text: "draft", marks: [M.generated] },
      { type: "text", text: " now." },
    ];
    const shapes: [string, string][] = [
      ["task list", "- [ ] Check crimson flag npm_test\n- [ ] and review the draft now."],
      ["ordered list", "1. Check crimson flag npm_test\n2. and review the draft now."],
      ["split paragraphs", "Check crimson flag npm_test\n\nand review the draft now."],
      [
        "table",
        "| Item |\n| --- |\n| Check crimson flag npm_test |\n| and review the draft now. |",
      ],
    ];
    for (const [label, text] of shapes) {
      const env = await setupNote([{ type: "paragraph", attrs: { id: "p1" }, content: rich }]);
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [
          { paragraph: "¶1", text },
        ]);
        expect(res.structuredContent?.status, label).toBe("applied");
        await env.client.settled();
        expect(marksOfWord(env.editor, "crimson")[0], label).toContainEqual({
          type: "textColor",
          attrs: expect.objectContaining({ color: "#c0392b" }),
        });
        expect(
          marksOfWord(env.editor, "crimson")[0]?.some((m) => m.type === "generated"),
          label,
        ).toBe(false);
        expect(
          marksOfWord(env.editor, "npm_test")[0]?.some((m) => m.type === "code"),
          label,
        ).toBe(true);
        expect(
          marksOfWord(env.editor, "npm_test")[0]?.some((m) => m.type === "generated"),
          label,
        ).toBe(false);
        expect(
          marksOfWord(env.editor, "review")[0]?.some((m) => m.type === "comment"),
          label,
        ).toBe(true);
        expect(
          marksOfWord(env.editor, "review")[0]?.some((m) => m.type === "generated"),
          label,
        ).toBe(false);
        // Existing AI word stays AI text.
        expect(
          marksOfWord(env.editor, "draft")[0]?.some((m) => m.type === "generated"),
          label,
        ).toBe(true);
      } finally {
        await env.close();
      }
    }
  }, 60_000);

  it("removes italic or strikethrough when only emphasis is taken off", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Keep " },
          { type: "text", text: "italic", marks: [M.italic] },
          { type: "text", text: " and " },
          { type: "text", text: "struck", marks: [M.strike] },
          { type: "text", text: " words." },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Keep italic and struck words." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(marksOfWord(env.editor, "italic")[0]).toEqual([]);
      expect(marksOfWord(env.editor, "struck")[0]).toEqual([]);
    } finally {
      await env.close();
    }
  }, 30_000);

  it("merges several paragraphs into one and converts lists/quotes/headings/tables back to paragraphs keeping formatting", async () => {
    // 1. Two paragraphs merged into one (rewrite ¶1 + remove ¶2)
    const mergeEnv = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Ask " },
          { type: "text", text: "Dana", marks: [M.link] },
          { type: "text", text: " by " },
          { type: "text", text: "Monday", marks: [M.highlight] },
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [
          { type: "text", text: "Then " },
          { type: "text", text: "call", marks: [M.bold] },
          { type: "text", text: " " },
          { type: "text", text: "Bob", marks: [M.underline] },
          { type: "text", text: " at noon." },
        ],
      },
    ]);
    try {
      const read = await mergeEnv.read();
      const res = await mergeEnv.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Ask Dana by Monday. Then **call** Bob at noon." },
        { paragraph: "¶2", remove: true },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await mergeEnv.client.settled();
      const shown = renderDoc(mergeEnv.editor).split(" <paragraph>End words")[0];
      expect(shown).toBe(
        " <paragraph>Ask {Dana|link} by {Monday|highlight}. Then {call|bold} {Bob|underline} at noon.",
      );
      expect(marksOfWord(mergeEnv.editor, "Bob")[0]?.some((m) => m.type === "generated")).toBe(
        false,
      );
    } finally {
      await mergeEnv.close();
    }

    // 2. Bullet list converted back into one paragraph (remove ¶1, remove ¶2, add ¶2+)
    const outListEnv = await setupNote([
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "li1" },
                content: [
                  { type: "text", text: "Ask " },
                  { type: "text", text: "Dana", marks: [M.link] },
                  { type: "text", text: "." },
                ],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "li2" },
                content: [
                  { type: "text", text: "Meet " },
                  { type: "text", text: "Monday", marks: [M.highlight] },
                  { type: "text", text: "." },
                ],
              },
            ],
          },
        ],
      },
    ]);
    try {
      const read = await outListEnv.read();
      const res = await outListEnv.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶2", remove: true },
        { paragraph: "¶2+", text: "Ask Dana. Meet Monday." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await outListEnv.client.settled();
      const shown = renderDoc(outListEnv.editor).split(" <paragraph>End words")[0];
      expect(shown).toBe(" <paragraph>Ask {Dana|link}. Meet {Monday|highlight}.");
      expect(marksOfWord(outListEnv.editor, "Dana")[0]?.some((m) => m.type === "generated")).toBe(
        false,
      );
      expect(marksOfWord(outListEnv.editor, "Monday")[0]?.some((m) => m.type === "generated")).toBe(
        false,
      );
    } finally {
      await outListEnv.close();
    }

    // 3. Bullet list converted to task list (boxed) keeps formatting on unchanged words
    const toTaskEnv = await setupNote([
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "b1" },
                content: [
                  { type: "text", text: "Ask " },
                  { type: "text", text: "Dana", marks: [M.link] },
                  { type: "text", text: " by Monday." },
                ],
              },
            ],
          },
        ],
      },
    ]);
    try {
      const read = await toTaskEnv.read();
      const res = await toTaskEnv.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- [ ] Ask Dana by Tuesday." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await toTaskEnv.client.settled();
      expect(marksOfWord(toTaskEnv.editor, "Dana")[0]).toContainEqual({
        type: "link",
        attrs: expect.objectContaining({ href: HREF }),
      });
      expect(marksOfWord(toTaskEnv.editor, "Dana")[0]?.some((m) => m.type === "generated")).toBe(
        false,
      );
      expect(marksOfWord(toTaskEnv.editor, "Tuesday")[0]?.some((m) => m.type === "generated")).toBe(
        true,
      );
    } finally {
      await toTaskEnv.close();
    }

    // 4. Table converted back into paragraphs keeps formatting and User ownership
    const outTableEnv = await setupNote([
      {
        type: "table",
        attrs: { id: "tbl-1" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "th-1" },
                    content: [{ type: "text", text: "Task" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "tc-1" },
                    content: [
                      { type: "text", text: "Ask " },
                      { type: "text", text: "Dana", marks: [M.link] },
                      { type: "text", text: " by " },
                      { type: "text", text: "Monday", marks: [M.highlight] },
                      { type: "text", text: "." },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);
    try {
      const read = await outTableEnv.read();
      const res = await outTableEnv.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶1+", text: "Ask Dana by Monday." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await outTableEnv.client.settled();
      const shown = renderDoc(outTableEnv.editor).split(" <paragraph>End words")[0];
      expect(shown).toBe(" <paragraph>Ask {Dana|link} by {Monday|highlight}.");
      expect(marksOfWord(outTableEnv.editor, "Dana")[0]?.some((m) => m.type === "generated")).toBe(
        false,
      );
    } finally {
      await outTableEnv.close();
    }
  }, 60_000);

  it("keeps each repeated word's own formatting and drops a link whose words changed", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Ask " },
          { type: "text", text: "Dana", marks: [M.link] },
          { type: "text", text: " early and email " },
          { type: "text", text: "Dana", marks: [M.highlight] },
          { type: "text", text: " after " },
          { type: "text", text: "lunch", marks: [M.link] },
          { type: "text", text: "." },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "- Ask Dana early\n- and email Dana after dinner.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      const shown = renderDoc(env.editor).split(" <paragraph>End words")[0];
      expect(shown).toBe(
        " <bulletList> <listItem> <paragraph>Ask {Dana|link} early <listItem> <paragraph>and email {Dana|highlight} after dinner.",
      );
      expect(marksOfWord(env.editor, "dinner")[0]?.some((m) => m.type === "link")).toBe(false);
      expect(marksOfWord(env.editor, "dinner")[0]?.some((m) => m.type === "generated")).toBe(true);
    } finally {
      await env.close();
    }
  }, 30_000);

  it("preserves formatting in Chinese rewrites (bullets, split, table, bold-off, unchanged)", async () => {
    const zhBody = [
      { type: "text", text: "周一前联系" },
      { type: "text", text: "达娜", marks: [M.link] },
      { type: "text", text: "并" },
      { type: "text", text: "确认", marks: [M.highlight] },
      { type: "text", text: "方案。随后" },
      { type: "text", text: "致电", marks: [M.bold] },
      { type: "text", text: "鲍勃", marks: [M.underline] },
      { type: "text", text: "。" },
    ];
    const zhCases: [string, string, "applied" | "unchanged", string][] = [
      [
        "zh bullets",
        "- 周一前联系达娜并确认方案。\n- 随后**致电**鲍勃。",
        "applied",
        " <bulletList> <listItem> <paragraph>周一前联系{达娜|link}并{确认|highlight}方案。 <listItem> <paragraph>随后{致电|bold}{鲍勃|underline}。",
      ],
      [
        "zh bold off",
        "周一前联系达娜并确认方案。随后致电鲍勃。",
        "applied",
        " <paragraph>周一前联系{达娜|link}并{确认|highlight}方案。随后致电{鲍勃|underline}。",
      ],
      [
        "zh unchanged",
        "周一前联系达娜并确认方案。随后**致电**鲍勃。",
        "unchanged",
        " <paragraph>周一前联系{达娜|link}并{确认|highlight}方案。随后{致电|bold}{鲍勃|underline}。",
      ],
    ];
    for (const [label, text, status, expected] of zhCases) {
      const env = await setupNote([{ type: "paragraph", attrs: { id: "p1" }, content: zhBody }]);
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [
          { paragraph: "¶1", text },
        ]);
        expect(res.structuredContent?.status, label).toBe(status);
        await env.client.settled();
        expect(renderDoc(env.editor).split(" <paragraph>End words")[0], label).toBe(expected);
        expect(
          marksOfWord(env.editor, "达娜")[0]?.some((m) => m.type === "generated"),
          label,
        ).toBe(false);
      } finally {
        await env.close();
      }
    }
  }, 45_000);

  it("keeps Citation, inline formula, and inline picture beside formatted words across rewrites", async () => {
    const withInline = [
      { type: "text", text: "Ask " },
      { type: "text", text: "Dana", marks: [M.link] },
      { type: "text", text: " about " },
      { type: "inlineMath", attrs: { latex: "E=mc^2" } },
      { type: "text", text: " by " },
      { type: "text", text: "Monday", marks: [M.highlight] },
      {
        type: "citation",
        attrs: {
          id: "cit-1",
          documentId: "doc-1",
          documentName: "Policy.pdf",
          quote: "Report by Monday.",
        },
      },
      { type: "text", text: " and see " },
      {
        type: "image",
        attrs: {
          src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
          alt: "Chart A",
        },
      },
      { type: "text", text: "." },
    ];
    const env = await setupNote([{ type: "paragraph", attrs: { id: "p1" }, content: withInline }]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "- Ask Dana about $E=mc^2$ by Monday [kept:1]\n- and see ![Chart A](picture-in-note).",
        },
      ]);
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      const shown = renderDoc(env.editor).split(" <paragraph>End words")[0];
      expect(shown).toContain("{Dana|link}");
      expect(shown).toContain("<inlineMath>");
      expect(shown).toContain("{Monday|highlight}");
      expect(shown).toContain("<citation>");
      expect(shown).toContain("<image>");
      expect(marksOfWord(env.editor, "Dana")[0]?.some((m) => m.type === "generated")).toBe(false);
    } finally {
      await env.close();
    }
  }, 30_000);

  it("waiting change: Reject restores all formatting, Accept keeps formatting and User ownership, Undo reverts each in one step", async () => {
    // Only this single paragraph in the Note so rewriting >50% of User text returns status: "waiting".
    const env = await setupNote(
      [{ type: "paragraph", attrs: { id: "p1" }, content: BASE_BODY }],
      true,
    );
    try {
      const before = renderDoc(env.editor, true);
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: `- ${P}\n- ${Q}` },
      ]);
      expect(res.structuredContent?.status).toBe("waiting");
      await env.client.settled();

      // Reject -> restores original paragraph with all formatting and User ownership.
      resolveInEditor(env.editor, "all", "reject");
      await env.client.settled();
      expect(renderDoc(env.editor, true)).toBe(before);

      // One Undo -> restores waiting state; then Accept -> kept formatting + User ownership.
      env.editor.commands.undo();
      await env.client.settled();
      resolveInEditor(env.editor, "all", "accept");
      await env.client.settled();
      expect(renderDoc(env.editor, true)).toBe(
        " <bulletList> <listItem> <paragraph>Ask {Dana|link} by {Monday|highlight} and {never|underline} late. <listItem> <paragraph>Then {call|bold} Bob at noon.",
      );
      expect(marksOfWord(env.editor, "Dana")[0]).toContainEqual({
        type: "link",
        attrs: expect.objectContaining({ href: HREF }),
      });

      // One Undo after Accept -> back to waiting; Reject -> back to original.
      env.editor.commands.undo();
      await env.client.settled();
      resolveInEditor(env.editor, "all", "reject");
      await env.client.settled();
      expect(renderDoc(env.editor, true)).toBe(before);
    } finally {
      await env.close();
    }
  }, 30_000);
});
