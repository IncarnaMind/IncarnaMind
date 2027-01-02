/**
 * Failing regression tests for AI edit faults 2–6 (from the 1,000-seed AI edit walk):
 * - Point 2 (Faults 6 & 14): section move and paragraph merge in one call preserve Citations,
 *   Footnotes (same IDs), formatting, and User ownership; `[kept:n]` / `[note:n]` never land as text.
 * - Point 3 (Fault 7): paragraphs holding an inline picture parse bold/emphasis and split cleanly
 *   without leaking literal `**` asterisks or raw `[alt](picture-in-note)` text.
 * - Point 4 (Faults 5 & 4): bold removal works when stars are kept elsewhere or only stars changed,
 *   and half-word bold stays User-owned on unchanged/unrelated edits.
 * - Point 5 (Fault 8): dropped sentences are reported in `result.removed` even when individual
 *   CJK characters or common words overlap remaining sentences; reworded sentences are not.
 * - Point 6 (Fault 9): a no-op call (including a paragraph holding a page break) never claims
 *   `status: "applied"`.
 */
import type { Editor, JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test } from "vitest";
import {
  CITATION_NODE,
  COMMENT_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  MIND_COMMENTS_FIELD,
  PAGE_BREAK_NODE,
  TEXT_COLOR_MARK,
} from "../../src/core/api";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { TINY_PNG } from "../helpers/aiEditWalkNote";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

interface ToolAnswer {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

const ANCHORS: JSONContent[] = [
  {
    type: "paragraph",
    attrs: { id: "anchor-1" },
    content: [
      {
        type: "text",
        text: "Anchor paragraph one holds enough untouched User prose so that single-section edits apply immediately rather than waiting.",
      },
    ],
  },
  {
    type: "paragraph",
    attrs: { id: "anchor-2" },
    content: [
      {
        type: "text",
        text: "Anchor paragraph two keeps additional User notes about seasonal timelines, quarterly milestones, and vendor obligations.",
      },
    ],
  },
  {
    type: "paragraph",
    attrs: { id: "anchor-3" },
    content: [
      {
        type: "text",
        text: "Anchor paragraph three records final approvals, regional operating figures, and sign-off procedures for review.",
      },
    ],
  },
];

async function openTestNote(blocks: JSONContent[], comments: { id: string; text: string }[] = []) {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Faults", description: "AI edit faults" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "A", folderIds: [folder.id], propose: true });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ title: "Fault Note", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "heading",
      attrs: { id: "h-title", level: 1 },
      content: [{ type: "text", text: "Fault Note" }],
    },
    ...blocks,
    ...ANCHORS,
  ]);
  if (comments.length > 0) {
    client.doc.transact(() => {
      const map = client.doc.getMap(MIND_COMMENTS_FIELD);
      for (const c of comments) {
        map.set(c.id, {
          id: c.id,
          author: null,
          createdAt: "2026-03-14T09:00:00.000Z",
          text: c.text,
          resolvedAt: null,
          replies: [],
        });
      }
    }, "seed-comments");
  }
  await client.settled();
  const editor = boundEditor(client, [ProposalReview]);

  const read = async () =>
    (await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true },
    })) as unknown as ToolAnswer;

  const propose = async (version: string, changes: Record<string, unknown>[]) => {
    const res = (await agent.callTool({
      name: "propose_changes",
      arguments: { mindId: mind.id, version, changes },
    })) as unknown as ToolAnswer;
    await client.settled();
    return res;
  };

  const close = async () => {
    editor.destroy();
    client.doc.destroy();
    await agent.close();
    core.close();
  };
  return { core, mind, client, editor, read, propose, close };
}

function marksOn(editor: Editor, word: string): string[] {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text?.includes(word)) {
      found.push(...node.marks.map((m) => m.type.name));
    }
  });
  return [...new Set(found)].sort();
}

function collectNodeIds(editor: Editor, typeName: string): string[] {
  const ids: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === typeName && typeof node.attrs.id === "string") {
      ids.push(node.attrs.id);
    }
  });
  return ids;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("Point 2 (Faults 6 & 14): section move, paragraph merge, and handle safety", () => {
  test("moving a section in one call keeps Citation/Footnote IDs, formatting, and User ownership", async () => {
    const env = await openTestNote(
      [
        {
          type: "heading",
          attrs: { id: "h-sec", level: 2 },
          content: [{ type: "text", text: "Budget" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-sec" },
          content: [
            { type: "text", text: "Ask " },
            {
              type: "text",
              text: "Dana",
              marks: [{ type: "link", attrs: { href: "https://example.org/dana" } }],
            },
            { type: "text", text: " by " },
            { type: "text", text: "Monday", marks: [{ type: "highlight" }] },
            { type: "text", text: " for " },
            {
              type: "text",
              text: "margin",
              marks: [{ type: TEXT_COLOR_MARK, attrs: { color: "#b84a39" } }],
            },
            { type: "text", text: " and " },
            {
              type: "text",
              text: "review",
              marks: [{ type: COMMENT_MARK, attrs: { id: "cm-move" } }],
            },
            { type: "text", text: "." },
            {
              type: CITATION_NODE,
              attrs: {
                id: "cit-move-1",
                documentId: "doc-m1",
                documentName: "Budget.pdf",
                quote: "Margin verified.",
                check: "supported",
              },
            },
            {
              type: FOOTNOTE_NODE,
              attrs: { id: "fn-move-1" },
              content: [{ type: "text", text: "Moved footnote." }],
            },
          ],
        },
      ],
      [{ id: "cm-move", text: "Check margin" }],
    );
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶2", remove: true },
        {
          paragraph: "¶end+",
          text: "## Budget\n\nAsk Dana by Monday for margin and review.[kept:1][note:1]",
        },
      ]);
      expect(res.isError).not.toBe(true);
      const visible = env.editor.state.doc.textContent.replaceAll("\u2060", "");
      expect(visible).not.toContain("[kept:1]");
      expect(visible).not.toContain("[note:1]");
      expect(collectNodeIds(env.editor, CITATION_NODE)).toEqual(["cit-move-1"]);
      expect(collectNodeIds(env.editor, FOOTNOTE_NODE)).toEqual(["fn-move-1"]);
      expect(marksOn(env.editor, "Dana")).toEqual(["link"]);
      expect(marksOn(env.editor, "Monday")).toEqual(["highlight"]);
      expect(marksOn(env.editor, "margin")).toEqual([TEXT_COLOR_MARK]);
      expect(marksOn(env.editor, "review")).toEqual([COMMENT_MARK]);
      expect(marksOn(env.editor, "Budget")).not.toContain(GENERATED_MARK);
    } finally {
      await env.close();
    }
  });

  test("merging two paragraphs in one call moves Citation, Footnote, formatting, and ownership from removed 2nd paragraph", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-first" },
        content: [{ type: "text", text: "First sentence stays." }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-second" },
        content: [
          { type: "text", text: "Second calls " },
          {
            type: "text",
            text: "Elena",
            marks: [{ type: "link", attrs: { href: "https://example.org/elena" } }],
          },
          { type: "text", text: "." },
          {
            type: CITATION_NODE,
            attrs: {
              id: "cit-merge-1",
              documentId: "doc-m2",
              documentName: "Plan.pdf",
              quote: "Elena leads.",
              check: "supported",
            },
          },
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "fn-merge-1" },
            content: [{ type: "text", text: "Merged footnote." }],
          },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "First sentence stays. Second calls Elena.[kept:1][note:1]" },
        { paragraph: "¶2", remove: true },
      ]);
      expect(res.isError).not.toBe(true);
      const visible = env.editor.state.doc.textContent.replaceAll("\u2060", "");
      expect(visible).not.toContain("[kept:1]");
      expect(visible).not.toContain("[note:1]");
      expect(collectNodeIds(env.editor, CITATION_NODE)).toEqual(["cit-merge-1"]);
      expect(collectNodeIds(env.editor, FOOTNOTE_NODE)).toEqual(["fn-merge-1"]);
      expect(marksOn(env.editor, "Elena")).toEqual(["link"]);
    } finally {
      await env.close();
    }
  });

  test("unplaceable [kept:n] or [note:n] never lands in a Note as literal text", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-plain" },
        content: [{ type: "text", text: "Plain paragraph without citations." }],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶0+", text: "Added line with stray [kept:1] and [note:1]." },
      ]);
      const visible = env.editor.state.doc.textContent.replaceAll("\u2060", "");
      if (!res.isError) {
        expect(visible).not.toMatch(/\[(?:kept|note):1\]/);
      } else {
        expect(visible).not.toContain("Added line");
      }
    } finally {
      await env.close();
    }
  });
});

describe("Point 3 (Fault 7): paragraphs with an inline picture parse emphasis and split cleanly", () => {
  test("rewriting and splitting a paragraph with an inline picture leaks no ** asterisks or raw picture text", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-img" },
        content: [
          { type: "text", text: "Overview sentence before picture. " },
          { type: IMAGE_NODE, attrs: { src: TINY_PNG, alt: "FigureA" } },
          { type: "text", text: " Keep notes for " },
          { type: "text", text: "audit", marks: [{ type: "bold" }] },
          { type: "text", text: " review with Dana." },
        ],
      },
    ]);
    try {
      // 1. In-place word edit
      const r1 = await env.read();
      const res1 = await env.propose(String(r1.structuredContent?.version ?? ""), [
        {
          paragraph: "¶1",
          text: "Overview sentence before picture. ![FigureA](picture-in-note) Keep records for **audit** review with Dana.",
        },
      ]);
      expect(res1.isError).not.toBe(true);
      expect(env.editor.state.doc.textContent).not.toContain("*");
      expect(env.editor.state.doc.textContent).not.toContain("picture-in-note");
      expect(marksOn(env.editor, "audit")).toContain("bold");

      // 2. Split into two paragraphs with the inline picture in the second paragraph
      const r2 = await env.read();
      const res2 = await env.propose(String(r2.structuredContent?.version ?? ""), [
        {
          paragraph: "¶1",
          text: "Overview sentence before picture.\n\n![FigureA](picture-in-note) Keep records for **audit** review with Dana.",
        },
      ]);
      expect(res2.isError).not.toBe(true);
      expect(env.editor.state.doc.textContent).not.toContain("*");
      expect(env.editor.state.doc.textContent).not.toContain("[FigureA](picture-in-note)");
      expect(marksOn(env.editor, "audit")).toContain("bold");
      let imgCount = 0;
      env.editor.state.doc.descendants((node) => {
        if (node.type.name === IMAGE_NODE) imgCount += 1;
      });
      expect(imgCount).toBe(1);
    } finally {
      await env.close();
    }
  });
});

describe("Point 4 (Faults 5 & 4): bold removal and half-word bold ownership", () => {
  test("half-word bold stays User-owned on exact same text and unrelated word edits", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-half" },
        content: [
          { type: "text", text: "The re" },
          { type: "text", text: "view", marks: [{ type: "bold" }] },
          { type: "text", text: " by Dana keeps baseline targets." },
        ],
      },
    ]);
    try {
      const r1 = await env.read();
      const res1 = await env.propose(String(r1.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "The re**view** by Dana keeps standard targets." },
      ]);
      expect(res1.isError).not.toBe(true);
      expect(marksOn(env.editor, "view")).toEqual(["bold"]);
      expect(marksOn(env.editor, "The re")).not.toContain(GENERATED_MARK);
    } finally {
      await env.close();
    }
  });

  test("bold comes off when only stars changed (even with $ amount and [n]) or when stars remain elsewhere", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-unbold" },
        content: [
          { type: "text", text: "Keep notes for " },
          { type: "text", text: "ledger", marks: [{ type: "bold" }] },
          { type: "text", text: " at $48.2 [1]." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-unbold-some" },
        content: [
          { type: "text", text: "Check " },
          { type: "text", text: "audit", marks: [{ type: "bold" }] },
          { type: "text", text: " and " },
          { type: "text", text: "budget", marks: [{ type: "bold" }] },
          { type: "text", text: " before Friday." },
        ],
      },
    ]);
    try {
      const r1 = await env.read();
      const res1 = await env.propose(String(r1.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "Keep notes for ledger at $48.2 [1]." },
      ]);
      expect(res1.isError).not.toBe(true);
      expect(res1.structuredContent?.status).toBe("applied");
      expect(marksOn(env.editor, "ledger")).not.toContain("bold");

      const r2 = await env.read();
      const res2 = await env.propose(String(r2.structuredContent?.version ?? ""), [
        { paragraph: "¶2", text: "Verify audit and **budget** before Monday." },
      ]);
      expect(res2.isError).not.toBe(true);
      expect(res2.structuredContent?.status).toBe("applied");
      expect(marksOn(env.editor, "audit")).not.toContain("bold");
      expect(marksOn(env.editor, "budget")).toContain("bold");

      // Ambiguous case: rewriting other words while dropping the only **stars** keeps bold and reports stayed
      const r3 = await env.read();
      const res3 = await env.propose(String(r3.structuredContent?.version ?? ""), [
        { paragraph: "¶2", text: "Verify audit and budget before Tuesday." },
      ]);
      expect(res3.isError).not.toBe(true);
      expect(marksOn(env.editor, "budget")).toContain("bold");
      expect(String(res3.structuredContent?.stayed ?? "")).not.toBe("");
    } finally {
      await env.close();
    }
  });

  test("half-word bold in Chinese stays User-owned on exact same text and unrelated edits", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-zh-half" },
        content: [
          { type: "text", text: "林明核对" },
          { type: "text", text: "预", marks: [{ type: "bold" }] },
          { type: "text", text: "算方案后维持基准指标。" },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "林明核对**预**算方案后维持标准指标。" },
      ]);
      expect(res.isError).not.toBe(true);
      expect(marksOn(env.editor, "预")).toEqual(["bold"]);
      expect(marksOn(env.editor, "算方案")).not.toContain(GENERATED_MARK);
    } finally {
      await env.close();
    }
  });
});

describe("Point 5 (Fault 8): dropped User sentence reported even when CJK chars overlap", () => {
  test("dropping a Chinese sentence that shares >=50% individual characters still sets result.removed", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-zh" },
        content: [
          {
            type: "text",
            text: "陈雪在2026年3月14日确认了11.5%并注明“二期方案”。当前进度为11.5%并由陈雪跟进“二期方案”。",
          },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "陈雪在2026年3月14日确认了11.5%并注明“二期方案”。" },
      ]);
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.status).toBe("applied");
      expect(String(res.structuredContent?.removed ?? "")).not.toBe("");
    } finally {
      await env.close();
    }
  });

  test("dropping a Chinese sentence whose characters appear across other remaining sentences still sets result.removed", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-zh-4" },
        content: [
          {
            type: "text",
            text: "当前进展为11.5%并由许宁跟进“净三十天”。当前进度为11.5%并由陈雪跟进“二期方案”。当前进度为2.6 亿元并由许宁跟进“二期方案”。许宁提出“净三十天”以控制成本在2.6 亿元以内。",
          },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        {
          paragraph: "¶1",
          text: "当前进展为11.5%并由许宁跟进“净三十天”。当前进度为2.6 亿元并由许宁跟进“二期方案”。许宁提出“净三十天”以控制成本在2.6 亿元以内。",
        },
      ]);
      expect(res.isError).not.toBe(true);
      expect(String(res.structuredContent?.removed ?? "")).toContain("陈雪");
    } finally {
      await env.close();
    }
  });

  test("rewording a sentence in place is not reported as dropped", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-reword" },
        content: [{ type: "text", text: "Dana confirmed the budget on Monday." }],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "Dana approved the spending plan on Tuesday." },
      ]);
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.removed).toBeUndefined();
    } finally {
      await env.close();
    }
  });
});

describe("Point 6 (Fault 9): no-op call never claims applied", () => {
  test("sending back exact same text on a paragraph with a page break returns unchanged, not applied", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-pb" },
        content: [
          { type: "text", text: "Summary line before page break." },
          { type: PAGE_BREAK_NODE },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "Summary line before page break." },
      ]);
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.status).toBe("unchanged");
      expect(res.structuredContent?.wrote).toBeUndefined();
    } finally {
      await env.close();
    }
  });
});

describe("formattingStayed notice fires only when emphasized words actually remain emphasized", () => {
  test("does not report formattingStayed when bold words are deleted or rewritten anew", async () => {
    const cases: readonly {
      name: string;
      text: string;
      expectStayed: boolean;
    }[] = [
      {
        name: "bold words gone, paragraph shortened",
        text: "The fee is paid in advance by the tenant.",
        expectStayed: false,
      },
      {
        name: "bold words gone, written anew",
        text: "Tenants pay before they move in.",
        expectStayed: false,
      },
      {
        name: "bold words stay, unbold asked",
        text: "The fee is £500 per month and it is paid in advance by the tenant.",
        expectStayed: false,
      },
      {
        name: "bold words stay, other words change",
        text: "The fee is £500 per month, payable in advance.",
        expectStayed: true,
      },
      {
        name: "bold words changed",
        text: "The fee is £650 per month and it is paid in advance by the tenant.",
        expectStayed: true,
      },
      {
        name: "kept bold",
        text: "The fee is **£500 per month**, payable in advance.",
        expectStayed: false,
      },
    ];
    for (const c of cases) {
      const env = await openTestNote([
        {
          type: "paragraph",
          attrs: { id: "p-fee" },
          content: [
            { type: "text", text: "The fee is " },
            { type: "text", text: "£500 per month", marks: [{ type: "bold" }] },
            { type: "text", text: " and it is paid in advance by the tenant." },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "p-outro" },
          content: [{ type: "text", text: "Outro" }],
        },
      ]);
      try {
        const r = await env.read();
        const res = await env.propose(String(r.structuredContent?.version ?? ""), [
          { paragraph: "¶1", text: c.text },
        ]);
        expect(res.isError, c.name).not.toBe(true);
        const stayed = String(res.structuredContent?.stayed ?? "");
        if (c.expectStayed) {
          expect(stayed, c.name).toContain("formatting");
        } else {
          expect(stayed, c.name).toBe("");
        }
      } finally {
        await env.close();
      }
    }
  });

  test("read_mind leaves literal [1] alone beside a real Citation in the same paragraph", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-lit-cit" },
        content: [
          { type: "text", text: "See " },
          { type: "text", text: "clause", marks: [{ type: "bold" }] },
          { type: "text", text: " [1] and verified " },
          {
            type: "citation",
            attrs: { id: "cit-lit-1", documentId: "doc-1", passageId: "pas-1" },
          },
          { type: "text", text: " notes." },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const readText = String(r.content?.[0]?.text ?? "");
      expect(readText).toContain("[1]");
      expect(readText.match(/\[kept:1\]/g)?.length).toBe(1);
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "See clause [1] and verified [kept:1] notes." },
      ]);
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent?.status).toBe("applied");
      expect(marksOn(env.editor, "clause")).not.toContain("bold");
      expect(env.editor.state.doc.textContent).toContain("[1]");
    } finally {
      await env.close();
    }
  });
});
