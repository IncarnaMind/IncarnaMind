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
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { createElement } from "../../src/core/answers/blocks";
import {
  CITATION_NODE,
  COMMENT_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  PAGE_BREAK_NODE,
  TEXT_COLOR_MARK,
} from "../../src/core/api";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { decideProposals } from "../../src/shared/proposals";
import { optionsWith, tides } from "../helpers/agentChanges";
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
      const beforeText = env.editor.state.doc.textContent;
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶0+", text: "Added line with stray [kept:1] and [note:1]." },
      ]);
      expect(res.isError).toBe(true);
      expect(env.editor.state.doc.textContent).toBe(beforeText);
    } finally {
      await env.close();
    }
  });

  test("moved word split across formatting runs is never truncated in carryHunkFormatting", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-split-src" },
        content: [
          { type: "text", text: "foo", marks: [{ type: "underline" }] },
          { type: "text", text: "bar" },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-split-dst" },
        content: [{ type: "text", text: "Keep original." }],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶2", text: "Keep original foobar." },
      ]);
      expect(res.isError).not.toBe(true);
      env.client.doc.transact(() => decideProposals(env.client.blocks, () => true, "accept"));
      await env.client.settled();
      expect(env.editor.state.doc.textContent).toContain("Keep original foobar.");
      expect(marksOn(env.editor, "foo")).toContain("underline");
      expect(marksOn(env.editor, "bar")).not.toContain("underline");
    } finally {
      await env.close();
    }
  });

  test("fresh Citation before or after a moved [kept:1] keeps both Citations and preserves the moved ID", async () => {
    for (const order of ["fresh-first", "kept-first"] as const) {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      let id = 0;
      const nextId = () => `mc-${++id}`;
      blocks.insert(0, [
        createElement({
          type: "paragraph",
          attrs: { id: nextId() },
          content: [
            { type: "text", text: "Tides rule the ferry " },
            { type: CITATION_NODE, attrs: { ...tides, id: "cit-tides-keep" } },
          ],
        }),
        createElement({
          type: "paragraph",
          attrs: { id: nextId() },
          content: [{ type: "text", text: "The moon pulls." }],
        }),
      ]);
      const note = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
      const text =
        order === "fresh-first"
          ? "The moon is grey [cite:moona001] and tides rule [kept:1]."
          : "The tides rule [kept:1] and the moon is grey [cite:moona001].";
      doc.transact(() =>
        proposeNamed(
          blocks,
          note,
          [
            { kind: "remove", at: 0 },
            { kind: "rewrite", at: 1, text },
          ],
          optionsWith(nextId),
        ),
      );
      doc.transact(() => decideProposals(blocks, () => true, "accept"));
      const cites: { id: unknown; docId: unknown }[] = [];
      for (const block of blocks.toArray()) {
        if (!(block instanceof Y.XmlElement)) continue;
        for (const child of block.toArray()) {
          if (child instanceof Y.XmlElement && child.nodeName === CITATION_NODE) {
            cites.push({
              id: child.getAttribute("id"),
              docId: child.getAttribute("documentId"),
            });
          }
        }
      }
      expect(cites, order).toHaveLength(2);
      const tidesCite = cites.find((c) => c.docId === tides.documentId);
      const moonCite = cites.find((c) => c.docId !== tides.documentId);
      expect(tidesCite?.id, order).toBe("cit-tides-keep");
      expect(moonCite, order).toBeDefined();
      expect(moonCite?.id, order).not.toBe("cit-tides-keep");
    }
  });

  test("splitting a paragraph with two different links on the same word keeps both links", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-two-links" },
        content: [
          {
            type: "text",
            text: "Alex",
            marks: [{ type: "link", attrs: { href: "https://example.com/a" } }],
          },
          { type: "text", text: ", " },
          {
            type: "text",
            text: "Alex",
            marks: [{ type: "link", attrs: { href: "https://example.com/b" } }],
          },
          { type: "text", text: " Chen approved the plan this morning." },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "Alex,\n\nAlex Chen approved the plan this afternoon." },
      ]);
      expect(res.isError).not.toBe(true);
      env.client.doc.transact(() => decideProposals(env.client.blocks, () => true, "accept"));
      await env.client.settled();
      const hrefs: string[] = [];
      env.editor.state.doc.descendants((node) => {
        if (!node.isText) return;
        for (const m of node.marks) {
          if (m.type.name === "link" && typeof m.attrs.href === "string") {
            hrefs.push(m.attrs.href);
          }
        }
      });
      expect(hrefs.sort()).toEqual(["https://example.com/a", "https://example.com/b"]);
    } finally {
      await env.close();
    }
  });

  test("masking token characters already present in source text stay intact beside inline pictures", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-mask-collide" },
        content: [
          { type: "text", text: "\uE010999\uE011 " },
          { type: "text", text: "bold", marks: [{ type: "bold" }] },
          { type: "text", text: " " },
          { type: IMAGE_NODE, attrs: { src: "data:image/png;base64,AA==", alt: "FigureZ" } },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "\uE010999\uE011 **bold** updated ![FigureZ](picture-in-note)" },
      ]);
      expect(res.isError).not.toBe(true);
      expect(env.editor.state.doc.textContent).toContain("\uE010999\uE011");
    } finally {
      await env.close();
    }
  });

  test("1,200 repeated identical sentences drop detection stays fast and reports the dropped sentence", async () => {
    const sentence = "The blue sky.";
    const before = `${`${sentence} `.repeat(1200).trim()}`;
    const after = `${`${sentence} `.repeat(1199).trim()}`;
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-many-sents" },
        content: [{ type: "text", text: before }],
      },
    ]);
    try {
      const r = await env.read();
      const t0 = performance.now();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: after },
      ]);
      const elapsedMs = performance.now() - t0;
      expect(res.isError).not.toBe(true);
      expect(elapsedMs).toBeLessThan(2000);
      expect(String(res.structuredContent?.removed ?? "")).toContain("The blue sky.");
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

  test("bold digit inside literal [1] does not hide a real Citation in the same paragraph", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-bold-lit-cit" },
        content: [
          { type: "text", text: "See [" },
          { type: "text", text: "1", marks: [{ type: "bold" }] },
          { type: "text", text: "] and verified " },
          {
            type: "citation",
            attrs: { id: "cit-bold-lit-1", documentId: "doc-1", passageId: "pas-1" },
          },
          { type: "text", text: " notes." },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const readText = String(r.content?.[0]?.text ?? "");
      expect(readText).toContain("[**1**]");
      expect(readText).toContain("[kept:1]");
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "See [**1**] and verified [kept:1] notes." },
      ]);
      expect(res.isError).not.toBe(true);
      expect(collectNodeIds(env.editor, CITATION_NODE)).toEqual(["cit-bold-lit-1"]);
    } finally {
      await env.close();
    }
  });

  test("colliding [note:1] in merged paragraphs attaches each footnote to its matching words", async () => {
    const env = await openTestNote([
      {
        type: "paragraph",
        attrs: { id: "p-dest-fn" },
        content: [
          { type: "text", text: "Destination clause." },
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "fn-dest-1" },
            content: [{ type: "text", text: "Destination note" }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-rem-fn" },
        content: [
          { type: "text", text: "Removed clause." },
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "fn-rem-1" },
            content: [{ type: "text", text: "Removed note" }],
          },
        ],
      },
    ]);
    try {
      const r = await env.read();
      const res = await env.propose(String(r.structuredContent?.version ?? ""), [
        { paragraph: "¶1", text: "Removed clause.[note:1] Destination clause.[note:1]" },
        { paragraph: "¶2", remove: true },
      ]);
      expect(res.isError).not.toBe(true);
      env.client.doc.transact(() => decideProposals(env.client.blocks, () => true, "accept"));
      await env.client.settled();
      const fnOrder: string[] = [];
      env.editor.state.doc.descendants((node) => {
        if (node.type.name === FOOTNOTE_NODE) fnOrder.push(String(node.attrs.id ?? ""));
      });
      expect(fnOrder).toEqual(["fn-rem-1", "fn-dest-1"]);
    } finally {
      await env.close();
    }
  });

  test("paragraph keeps its own Citation when a longer neighbour is removed, and moves the removed Citation only when its sentence moves", () => {
    const harbours = {
      ...tides,
      documentId: "doc-harbours-1",
      documentName: "Harbours.pdf",
      quote: "Harbour revenue rose steadily.",
    };
    const runCase = (
      p0Text: string,
      p1Text: string,
      rewritten: string,
      kind: "citation" | "footnote" = "citation",
    ) => {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      let id = 0;
      const nextId = () => `ms-${++id}`;
      const nodeFor = (tag: "a" | "b") =>
        kind === "citation"
          ? {
              type: CITATION_NODE,
              attrs:
                tag === "a" ? { ...tides, id: "cit-tides" } : { ...harbours, id: "cit-harbours" },
            }
          : {
              type: FOOTNOTE_NODE,
              attrs: { id: tag === "a" ? "fn-tides" : "fn-harbours" },
              content: [{ type: "text", text: tag === "a" ? "Note A" : "Note B" }],
            };
      blocks.insert(0, [
        createElement({
          type: "paragraph",
          attrs: { id: nextId() },
          content: [{ type: "text", text: p0Text }, nodeFor("a"), { type: "text", text: "." }],
        }),
        createElement({
          type: "paragraph",
          attrs: { id: nextId() },
          content: [{ type: "text", text: p1Text }, nodeFor("b"), { type: "text", text: "." }],
        }),
      ]);
      const note = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
      doc.transact(() =>
        proposeNamed(
          blocks,
          note,
          [
            { kind: "remove", at: 0 },
            { kind: "rewrite", at: 1, text: rewritten },
          ],
          optionsWith(nextId),
        ),
      );
      doc.transact(() => decideProposals(blocks, () => true, "accept"));
      const keptIds: string[] = [];
      for (const block of blocks.toArray()) {
        if (!(block instanceof Y.XmlElement)) continue;
        for (const child of block.toArray()) {
          if (
            child instanceof Y.XmlElement &&
            (child.nodeName === CITATION_NODE || child.nodeName === FOOTNOTE_NODE)
          ) {
            keptIds.push(String(child.getAttribute("id") ?? ""));
          }
        }
      }
      return keptIds;
    };

    // Row 1: stop-words in a long removed paragraph must not steal ¶2's own Citation
    expect(
      runCase(
        "The report of the board is on the table and it is in the file ",
        "Revenue was 50M ",
        "The revenue of the year is on track and it was 50M in total [kept:1].",
      ),
    ).toEqual(["cit-harbours"]);

    // Row 2: partial phrase overlap with a long removed paragraph still keeps ¶2's own Citation
    expect(
      runCase(
        "The plan for the first half of the year is to hire ten people and to open an office in Leeds ",
        "Sales grew 12% ",
        "Sales grew 12% in the first half of the year, and the plan is to hold that pace [kept:1].",
      ),
    ).toEqual(["cit-harbours"]);

    // Row 3: real move of ¶1's sentence carries ¶1's Citation
    expect(
      runCase(
        "The plan for the first half of the year is to hire ten people and to open an office in Leeds ",
        "Sales grew 12% ",
        "Sales grew 12%. The plan for the first half of the year is to hire ten people and to open an office in Leeds [kept:1].",
      ),
    ).toEqual(["cit-tides"]);

    // Row 4: slightly reworded move of ¶1's sentence still carries ¶1's Citation
    expect(
      runCase(
        "The plan for the first half of the year is to hire ten people and to open an office in Leeds ",
        "Sales grew 12% ",
        "Sales grew 12%. The plan for the first half of the year is to hire twelve staff and open an office in Leeds [kept:1].",
      ),
    ).toEqual(["cit-tides"]);

    // Chinese twins: own Citation wins on expansion; removed Citation wins when its sentence moves
    expect(
      runCase(
        "今年上半年公司计划在利兹开设新的办公室并招聘十人",
        "销售增长 12%",
        "今年上半年公司销售增长 12%[kept:1]。",
      ),
    ).toEqual(["cit-harbours"]);
    expect(
      runCase(
        "公司董事会关于年度预算和渠道布局的专项报告已归档",
        "营收为 5,000 万元",
        "今年公司年度营收为 5,000 万元并保持稳健[kept:1]。",
      ),
    ).toEqual(["cit-harbours"]);
    expect(
      runCase(
        "今年上半年公司计划在利兹开设新的办公室并招聘十人",
        "销售增长 12%",
        "销售增长 12%。今年上半年公司计划在利兹开设新办公室并招聘十二人[kept:1]。",
      ),
    ).toEqual(["cit-tides"]);

    // Footnotes follow the exact same share rule
    expect(
      runCase(
        "The report of the board is on the table and it is in the file ",
        "Revenue was 50M ",
        "The revenue of the year is on track and it was 50M in total [note:1].",
        "footnote",
      ),
    ).toEqual(["fn-harbours"]);
    expect(
      runCase(
        "The plan for the first half of the year is to hire ten people and to open an office in Leeds ",
        "Sales grew 12% ",
        "Sales grew 12%. The plan for the first half of the year is to hire ten people and to open an office in Leeds [note:1].",
        "footnote",
      ),
    ).toEqual(["fn-tides"]);
  });
});
