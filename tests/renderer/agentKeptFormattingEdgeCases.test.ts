/**
 * Regression tests for kept formatting & `KEPT_USER_MARK` edge cases:
 * 1. Per-block `REWRITTEN_SHARE` (reworded whole EN/ZH -> one AI run, no lone-space patchwork;
 *    split with one rewritten half + one kept half; merges in both directions).
 * 2. `KEPT_USER_MARK` lifecycle: typing inside a waiting proposal preserves `keptUser` through
 *    Accept/Reject/Undo; typing in an ordinary AI paragraph changes no other stored mark;
 *    allowed beside inline code; stripped from copy, exports, AI snapshots, and Check.
 * 3. Single-use consumption (hunks, replaces, oneForOne), raised digits, comment on inline code,
 *    and version tracking on `unchanged` after User edits elsewhere.
 * 4. Waiting whole-Block replacement reports `wrote` (`Waiting for the User (¶1)`).
 */
import type { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { everySentence, hasAiText } from "../../src/core/answers/checks/sentences";
import {
  GENERATED_MARK,
  KEPT_USER_MARK,
  MIND_CONTENT_FIELD,
  PAGE_BREAK_NODE,
} from "../../src/core/api";
import { shownCopySlice } from "../../src/renderer/src/editor/proposalCopy";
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
  code: { type: "code" },
  superscript: { type: "superscript" },
  generated: { type: "generated" },
  comment: (id: string) => ({
    type: "comment",
    attrs: { id, text: `Note ${id}`, author: "User", createdAt: "2026-01-01T00:00:00.000Z" },
  }),
};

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

function runsOf(editor: Editor, blockIndex = 0) {
  const runs: { text: string; marks: string[] }[] = [];
  const block = editor.state.doc.child(blockIndex);
  block.descendants((node) => {
    if (node.isText) {
      runs.push({ text: node.text ?? "", marks: node.marks.map((m) => m.type.name).sort() });
    }
  });
  return runs;
}

function marksOfWord(editor: Editor, word: string): string[][] {
  const found: string[][] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text?.includes(word)) {
      found.push(node.marks.map((m) => m.type.name).sort());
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

describe("Point 1: per-block REWRITTEN_SHARE and no lone-space patchwork", () => {
  it("reworded whole paragraph (EN & ZH) is all AI text with no User-space patchwork, while keeping word formatting", async () => {
    const enEnv = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p-en" },
        content: [
          { type: "text", text: "The team will ship the new pricing page on Friday because key " },
          { type: "text", text: "accounts", marks: [M.link] },
          { type: "text", text: " asked." },
        ],
      },
    ]);
    try {
      const read = await enEnv.read();
      const res = await enEnv.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "Because key accounts requested it during our latest check-in, we plan to launch the pricing update.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await enEnv.client.settled();
      const runs = runsOf(enEnv.editor, 0);
      expect(runs.length).toBeGreaterThan(0);
      expect(runs.every((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
      expect(marksOfWord(enEnv.editor, "accounts")[0]).toContain("link");
    } finally {
      await enEnv.close();
    }

    const zhEnv = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p-zh" },
        content: [
          { type: "text", text: "团队将在周五发布新定价页，因为" },
          { type: "text", text: "重点客户", marks: [M.highlight] },
          { type: "text", text: "提出了要求。" },
        ],
      },
    ]);
    try {
      const read = await zhEnv.read();
      const res = await zhEnv.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "因为重点客户在最近一次沟通里提了要求，我们打算推进定价更新。",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await zhEnv.client.settled();
      const runs = runsOf(zhEnv.editor, 0);
      expect(runs.length).toBeGreaterThan(0);
      expect(runs.every((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
      expect(marksOfWord(zhEnv.editor, "重点客户")[0]).toContain("highlight");
    } finally {
      await zhEnv.close();
    }

    // Split where first half is mostly rewritten and second half is unchanged:
    // per-block REWRITTEN_SHARE makes block 0 all AI and keeps block 1 User's.
    const splitEnv = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p-split" },
        content: [
          { type: "text", text: "Old opening words for the first sentence. Then " },
          { type: "text", text: "Dana", marks: [M.link] },
          { type: "text", text: " calls Bob at noon." },
        ],
      },
    ]);
    try {
      const read = await splitEnv.read();
      const res = await splitEnv.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "Brand new introduction written completely from scratch.\n\nThen Dana calls Bob at noon.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await splitEnv.client.settled();
      expect(runsOf(splitEnv.editor, 0).every((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
      expect(runsOf(splitEnv.editor, 1).some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(marksOfWord(splitEnv.editor, "Dana")[0]).toContain("link");
    } finally {
      await splitEnv.close();
    }
  }, 45_000);

  it("merges two paragraphs in both directions (remove 1st + rewrite 2nd, and rewrite 1st + remove 2nd) keeping both paragraphs' formatting", async () => {
    const two = [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "First " },
          { type: "text", text: "alpha", marks: [M.link] },
          { type: "text", text: " note." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [
          { type: "text", text: "Second " },
          { type: "text", text: "beta", marks: [M.highlight] },
          { type: "text", text: " note." },
        ],
      },
    ];
    for (const [label, changes] of [
      [
        "prose: rewrite 1st, remove 2nd",
        [
          { paragraph: "¶1", text: "First alpha note. Second beta note." },
          { paragraph: "¶2", remove: true },
        ],
      ],
      [
        "prose: remove 1st, rewrite 2nd",
        [
          { paragraph: "¶1", remove: true },
          { paragraph: "¶2", text: "First alpha note. Second beta note." },
        ],
      ],
      [
        "quote: rewrite 1st, remove 2nd",
        [
          { paragraph: "¶1", text: "> First alpha note. Second beta note." },
          { paragraph: "¶2", remove: true },
        ],
      ],
      [
        "quote: remove 1st, rewrite 2nd",
        [
          { paragraph: "¶1", remove: true },
          { paragraph: "¶2", text: "> First alpha note. Second beta note." },
        ],
      ],
    ] as const) {
      const env = await setupNote(two);
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [...changes]);
        expect(res.structuredContent?.status, label).toBe("applied");
        await env.client.settled();
        expect(marksOfWord(env.editor, "alpha")[0], label).toContain("link");
        expect(marksOfWord(env.editor, "alpha")[0], label).not.toContain(GENERATED_MARK);
        expect(marksOfWord(env.editor, "beta")[0], label).toContain("highlight");
        expect(marksOfWord(env.editor, "beta")[0], label).not.toContain(GENERATED_MARK);
      } finally {
        await env.close();
      }
    }
  }, 60_000);
});

describe("Point 2: KEPT_USER_MARK schema, typing, copy, export, snapshot, Check, Undo", () => {
  it("typing inside a waiting bullet preserves keptUser through Accept, Undo restores it, Reject keeps User typing", async () => {
    const env = await setupNote(
      [
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [
            { type: "text", text: "Ask " },
            { type: "text", text: "Dana", marks: [M.link] },
            { type: "text", text: " with " },
            { type: "text", text: "npm_test", marks: [M.code] },
            { type: "text", text: " today. Call Bob later." },
          ],
        },
      ],
      true,
    );
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- Ask Dana with `npm_test` today.\n- Call Bob later." },
      ]);
      expect(res.structuredContent?.status).toBe("waiting");
      await env.client.settled();

      // While waiting: keptUser is present beside inline code in the inserted bullet (index 1;
      // index 0 is the original waiting-deleted paragraph), stripped on copy, absent from
      // Markdown/Word export, AI snapshot, and Check.
      const waitingCodeMarks = marksOfWord(env.editor, "npm_test")[1];
      expect(waitingCodeMarks).toContain("code");
      expect(waitingCodeMarks).toContain(KEPT_USER_MARK);
      expect(waitingCodeMarks).not.toContain(GENERATED_MARK);

      const fullSlice = env.editor.state.doc.slice(0, env.editor.state.doc.content.size);
      const copied = shownCopySlice(fullSlice);
      let sawKeptInCopy = false;
      copied.content.descendants((n) => {
        if (n.marks.some((m) => m.type.name === KEPT_USER_MARK)) sawKeptInCopy = true;
      });
      expect(sawKeptInCopy).toBe(false);

      const blocks = env.client.doc.getXmlFragment(MIND_CONTENT_FIELD);
      const mdExport = await env.core.exportMind(env.mind.id, { format: "markdown" });
      expect(Buffer.from(mdExport.data).toString("utf8")).not.toContain(KEPT_USER_MARK);
      const docxExport = await env.core.exportMind(env.mind.id, {
        format: "docx",
        trackChanges: true,
        markAiText: true,
      });
      expect(Buffer.from(docxExport.data).toString("latin1")).not.toContain(KEPT_USER_MARK);
      // Kept User words in a waiting replacement do not count as AI text in Check or Word export.
      expect(docxExport.markAiText).toBeNull();
      const snap = await env.read();
      expect(JSON.stringify(snap)).not.toContain(KEPT_USER_MARK);
      const sentences = everySentence(blocks);
      expect(JSON.stringify(sentences)).not.toContain(KEPT_USER_MARK);
      expect(sentences.some((s) => hasAiText(blocks, s))).toBe(false);

      // Type " ok" inside the first waiting bullet item ("...today." -> "...today. ok").
      let insertPos = -1;
      env.editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes("today.")) {
          insertPos = pos + node.text.indexOf("today.") + "today.".length;
        }
      });
      expect(insertPos).toBeGreaterThan(0);
      env.editor.view.dispatch(env.editor.state.tr.insertText(" ok", insertPos));
      await env.client.settled();

      // Accept -> "Dana", "npm_test", and " ok" are all User text (no generated, no keptUser).
      resolveInEditor(env.editor, "all", "accept");
      await env.client.settled();
      expect(marksOfWord(env.editor, "Dana")[0]).toContain("link");
      expect(marksOfWord(env.editor, "Dana")[0]).not.toContain(GENERATED_MARK);
      expect(marksOfWord(env.editor, "Dana")[0]).not.toContain(KEPT_USER_MARK);
      expect(marksOfWord(env.editor, "npm_test")[0]).toContain("code");
      expect(marksOfWord(env.editor, "npm_test")[0]).not.toContain(GENERATED_MARK);
      expect(marksOfWord(env.editor, "ok")[0]).not.toContain(GENERATED_MARK);

      // Undo after Accept restores the waiting state with KEPT_USER_MARK intact on the bullet (index 1).
      env.editor.commands.undo();
      await env.client.settled();
      expect(marksOfWord(env.editor, "Dana")[1]).toContain(KEPT_USER_MARK);

      // Reject drops the waiting carried words and keeps the User's typed " ok" and original text.
      resolveInEditor(env.editor, "all", "reject");
      await env.client.settled();
      const finalText = env.editor.getText();
      expect(finalText).toContain("Ask Dana with npm_test today.");
      expect(finalText).toContain("ok");
      expect(marksOfWord(env.editor, "ok")[0]).not.toContain(GENERATED_MARK);
    } finally {
      await env.close();
    }
  }, 45_000);

  it("typing one letter in an ordinary AI paragraph changes no other stored mark", async () => {
    const env = await setupNote(
      [
        {
          type: "paragraph",
          attrs: { id: "p-ai" },
          content: [
            { type: "text", text: "First AI sentence. ", marks: [M.generated] },
            { type: "text", text: "Second AI sentence.", marks: [M.generated] },
          ],
        },
      ],
      true,
    );
    try {
      const readDelta = (): { insert: unknown; attributes?: Record<string, unknown> }[] => {
        const p = env.client.doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
        const t = p instanceof Y.XmlElement ? p.get(0) : null;
        return t instanceof Y.XmlText ? t.toDelta() : [];
      };
      const beforeAttrs = JSON.stringify(readDelta()[0]?.attributes);
      expect(beforeAttrs).toBe(JSON.stringify({ [GENERATED_MARK]: {} }));

      env.editor.view.dispatch(env.editor.state.tr.insertText("X", 1));
      await env.client.settled();

      const after = readDelta();
      const aiRun = after.find(
        (r) => typeof r.insert === "string" && r.insert.includes("Second AI"),
      );
      expect(JSON.stringify(aiRun?.attributes)).toBe(beforeAttrs);
    } finally {
      await env.close();
    }
  }, 30_000);
});

describe("Point 3 & Point 4: single-use, raised digits, inline-code comment, unchanged version, waiting wrote", () => {
  it("single-use consumption across hunks, replaces, and oneForOne retained paragraphs", async () => {
    // 1. Hunks: removed linked Monday lends formatting only once to "Monday and Monday."
    const env1 = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Meet on " },
          { type: "text", text: "Monday", marks: [M.link] },
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "Tuesday and Thursday." }],
      },
    ]);
    try {
      const read = await env1.read();
      const res = await env1.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶2", text: "Monday and Monday." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env1.client.settled();
      const mondays = marksOfWord(env1.editor, "Monday");
      expect(mondays.filter((m) => m.includes("link"))).toHaveLength(1);
    } finally {
      await env1.close();
    }

    // 2. Replaces: removed linked "Shared secret." lends formatting only to the first quote.
    const env2 = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Shared ", marks: [M.link] },
          { type: "text", text: "secret." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "Placeholder one." }],
      },
      {
        type: "paragraph",
        attrs: { id: "p3" },
        content: [{ type: "text", text: "Placeholder two." }],
      },
    ]);
    try {
      const read = await env2.read();
      const res = await env2.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶2", text: "> Shared secret." },
        { paragraph: "¶3", text: "> Shared secret." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env2.client.settled();
      const shareds = marksOfWord(env2.editor, "Shared");
      expect(shareds.filter((m) => m.includes("link"))).toHaveLength(1);
    } finally {
      await env2.close();
    }

    // 3. oneForOne retaining original beside sibling addition starting with the same linked word.
    const env3 = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Alpha", marks: [M.link] },
          { type: "text", text: " beta gamma delta." },
        ],
      },
    ]);
    try {
      const read = await env3.read();
      const res = await env3.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Alpha new.\n\nAlpha beta gamma delta." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env3.client.settled();
      const firstRuns = runsOf(env3.editor, 0);
      const secondRuns = runsOf(env3.editor, 1);
      expect(firstRuns.some((r) => r.marks.includes("link"))).toBe(false);
      expect(firstRuns.every((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
      expect(secondRuns.some((r) => r.text.includes("Alpha") && r.marks.includes("link"))).toBe(
        true,
      );
      expect(secondRuns.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
    } finally {
      await env3.close();
    }
  }, 60_000);

  it("strips redundant superscript on already-raised Unicode digits (10²) in heading & bullet rewrites", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Area 10" },
          { type: "text", text: "²", marks: [M.superscript] },
          { type: "text", text: "." },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "## Surface 10²." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(marksOfWord(env.editor, "²")[0]).not.toContain("superscript");
    } finally {
      await env.close();
    }
  }, 30_000);

  it("keeps a comment on inline code attached only to the code span when rewriting into a heading", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "npm_test", marks: [M.code, M.comment("c1")] },
          { type: "text", text: " " },
          { type: "text", text: "review", marks: [M.comment("c2")] },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "## `npm_test` new text" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      const commentIdsOf = (word: string) => {
        const ids: string[] = [];
        env.editor.state.doc.descendants((node) => {
          if (node.isText && node.text?.includes(word)) {
            for (const m of node.marks) {
              if (m.type.name === "comment" && typeof m.attrs.id === "string") ids.push(m.attrs.id);
            }
          }
        });
        return ids;
      };
      expect(commentIdsOf("npm_test")).toEqual(["c1"]);
      expect(commentIdsOf("new text")).not.toContain("c1");
      expect(commentIdsOf("new text")).toContain("c2");
    } finally {
      await env.close();
    }
  }, 30_000);

  it("records the returned version on an unchanged call after a User edit elsewhere so the next rewrite succeeds", async () => {
    const env = await setupNote([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Alpha line." }] },
      { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "Beta line." }] },
    ]);
    try {
      const read = await env.read();
      const v1 = String(read.structuredContent?.version);
      // User edits ¶2 (Beta -> Beta edited) while AI sends an unchanged rewrite of ¶1.
      let betaPos = -1;
      env.editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes("Beta line.")) {
          betaPos = pos + "Beta line.".length;
        }
      });
      env.editor.view.dispatch(env.editor.state.tr.insertText(" Extra.", betaPos));
      await env.client.settled();

      const noop = await env.propose(v1, [{ paragraph: "¶1", text: "Alpha line." }]);
      expect(noop.structuredContent?.status).toBe("unchanged");
      const v2 = String(noop.structuredContent?.version);
      expect(v2).not.toBe(v1);

      const next = await env.propose(v2, [{ paragraph: "¶2", text: "Beta updated." }]);
      expect(next.isError).not.toBe(true);
      expect(next.structuredContent?.status).toBe("applied");
    } finally {
      await env.close();
    }
  }, 30_000);

  it("waiting replacement into quote, heading, and table reports wrote with the replaced paragraph name", async () => {
    for (const [label, text] of [
      ["quote", "> Ask Dana by Monday."],
      ["heading", "## Ask Dana by Monday."],
      ["table", "| Who | When |\n| --- | --- |\n| Dana | Monday |"],
    ] as const) {
      const env = await setupNote(
        [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "Ask Dana by Monday." }],
          },
        ],
        true,
      );
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [
          { paragraph: "¶1", text },
        ]);
        expect(res.structuredContent?.status, label).toBe("waiting");
        expect(String(res.structuredContent?.wrote ?? ""), label).toContain("¶1");
      } finally {
        await env.close();
      }
    }
  }, 45_000);

  it("splitting a paragraph with an inline picture keeps the picture live and preserves comments in the second half (Seed 829)", async () => {
    const TINY_PNG =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p-pic-split" },
        content: [
          { type: "text", text: "First short clause. " },
          { type: "image", attrs: { src: TINY_PNG, alt: "InlineFigure1" } },
          { type: "text", text: " Second clause before split. " },
          {
            type: "text",
            text: "The review by Marcus Chen keeps baseline targets steady. 请在2026-03-14前联系",
          },
          { type: "text", text: "陈雪", marks: [M.comment("cm4")] },
          { type: "text", text: "并保留关键条款以及后续安排。" },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "First short clause. ![InlineFigure1](picture-in-note) Second clause before split.\n\nThe review by Marcus Chen keeps baseline targets steady. 请在2026-03-14前联系陈雪并保留关键条款以及后续安排。",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      expect(res.structuredContent?.stayed).toBeUndefined();
      await env.client.settled();
      let imageCount = 0;
      env.editor.state.doc.child(0).descendants((n) => {
        if (n.type.name === "image") imageCount += 1;
      });
      expect(imageCount).toBe(1);
      expect(env.editor.state.doc.child(0).textContent).not.toContain("picture-in-note");
      expect(marksOfWord(env.editor, "陈雪")[0]).toContain("comment");
      expect(marksOfWord(env.editor, "陈雪")[0]).not.toContain(GENERATED_MARK);
    } finally {
      await env.close();
    }
  }, 30_000);

  it("sending a paragraph holding a page break back unchanged returns unchanged and keeps the page break", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p-pb" },
        content: [
          { type: "text", text: "Keep vendor notes with Dana Lin for " },
          { type: "text", text: "audit", marks: [{ type: "bold" }] },
          { type: "text", text: " check on 2026-03-14." },
          { type: PAGE_BREAK_NODE },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "Keep vendor notes with Dana Lin for **audit** check on 2026-03-14.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("unchanged");
      await env.client.settled();
      let pbCount = 0;
      env.editor.state.doc.descendants((n) => {
        if (n.type.name === PAGE_BREAK_NODE) pbCount += 1;
      });
      expect(pbCount).toBe(1);
    } finally {
      await env.close();
    }
  }, 30_000);
});
