/**
 * Connected AI tests for keeping a User's own Block intact (same Block id, formatting, comments,
 * and User ownership) when the AI sends it back word-for-word or with a small edit beside
 * additions: before, after, both sides, the title (¶0), a list item split in two, and tie-breaking,
 * both applied and waiting, with Accept, Reject, and one-step Undo.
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

const HREF = "https://example.com/budget";
const USER_PARA_ID = "user-para-1";
const TITLE_ID = "user-title-0";
const LIST_ITEM_ID = "user-item-1";

const USER_PARA_TEXT = "The committee approved the budget in March.";
const USER_PARA_CONTENT = [
  { type: "text", text: "The " },
  { type: "text", text: "committee", marks: [{ type: "link", attrs: { href: HREF } }] },
  { type: "text", text: " approved the " },
  {
    type: "text",
    text: "budget",
    marks: [
      {
        type: "comment",
        attrs: {
          id: "c-budget",
          text: "Confirm figure",
          author: "User",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
    ],
  },
  { type: "text", text: " in March." },
];

const ANCHOR_PARAS = [
  {
    type: "paragraph",
    attrs: { id: "anchor-1" },
    content: [
      {
        type: "text",
        text: "Alpha background paragraph kept unchanged so small edits apply immediately without exceeding half of the user text.",
      },
    ],
  },
  {
    type: "paragraph",
    attrs: { id: "anchor-2" },
    content: [
      {
        type: "text",
        text: "Beta closing paragraph kept unchanged with plenty of additional user words for the immediate apply threshold.",
      },
    ],
  },
];

function blockInfo(editor: Editor): {
  type: string;
  id: string | null;
  text: string;
  level?: number;
  hasGenerated: boolean;
  hasLink: boolean;
  hasComment: boolean;
}[] {
  const out: {
    type: string;
    id: string | null;
    text: string;
    level?: number;
    hasGenerated: boolean;
    hasLink: boolean;
    hasComment: boolean;
  }[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "paragraph" && node.type.name !== "heading") return true;
    let hasGenerated = false;
    let hasLink = false;
    let hasComment = false;
    node.descendants((child) => {
      if (!child.isText) return;
      for (const mark of child.marks) {
        if (mark.type.name === "generated") hasGenerated = true;
        if (mark.type.name === "link") hasLink = true;
        if (mark.type.name === "comment") hasComment = true;
      }
    });
    out.push({
      type: node.type.name,
      id: typeof node.attrs.id === "string" ? node.attrs.id : null,
      text: node.textContent,
      ...(node.type.name === "heading" && { level: Number(node.attrs.level) }),
      hasGenerated,
      hasLink,
      hasComment,
    });
    return false;
  });
  return out;
}

async function setup(blocks: unknown[], immediate: boolean) {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Keep", description: "Keep" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "A", folderIds: [folder.id], propose: true });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ title: "N", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  const events: { step: string | null; added: number; changed: number }[] = [];
  const off = core.on("agents.noteChanged", (event) => {
    if (event.mindId === mind.id && event.kind === "changed") {
      events.push({ step: event.step, added: event.added, changed: event.changed });
    }
  });
  writeMind(client, (immediate ? [...blocks, ...ANCHOR_PARAS] : blocks) as never);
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
    off();
    editor.destroy();
    await agent.close();
    core.close();
  };
  return { core, mind, client, editor, events, read, propose, close };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("AI returning the User's own Block word-for-word or with a small edit beside additions", () => {
  const positions: {
    name: string;
    text: string;
    expectedOrder: string[];
    keptIndex: number;
    addedCount: number;
  }[] = [
    {
      name: "addition before unchanged paragraph",
      text: `Key takeaway: funds are ready.\n\n${USER_PARA_TEXT}`,
      expectedOrder: ["Key takeaway: funds are ready.", USER_PARA_TEXT],
      keptIndex: 1,
      addedCount: 1,
    },
    {
      name: "addition after unchanged paragraph",
      text: `${USER_PARA_TEXT}\n\nNext step: notify departments.`,
      expectedOrder: [USER_PARA_TEXT, "Next step: notify departments."],
      keptIndex: 0,
      addedCount: 1,
    },
    {
      name: "additions on both sides of unchanged paragraph",
      text: `Summary line.\n\n${USER_PARA_TEXT}\n\nFollow-up line.`,
      expectedOrder: ["Summary line.", USER_PARA_TEXT, "Follow-up line."],
      keptIndex: 1,
      addedCount: 2,
    },
  ];

  it.each(positions)(
    "$name (applied + undo)",
    async ({ text, expectedOrder, keptIndex, addedCount }) => {
      const env = await setup(
        [{ type: "paragraph", attrs: { id: USER_PARA_ID }, content: USER_PARA_CONTENT }],
        true,
      );
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [
          { paragraph: "¶1", text },
        ]);
        expect(res.structuredContent?.status).toBe("applied");
        await env.client.settled();

        const infos = blockInfo(env.editor).slice(0, expectedOrder.length);
        expect(infos.map((b) => b.text)).toEqual(expectedOrder);
        expect(infos[keptIndex]?.id).toBe(USER_PARA_ID);
        expect(infos[keptIndex]?.hasGenerated).toBe(false);
        expect(infos[keptIndex]?.hasLink).toBe(true);
        expect(infos[keptIndex]?.hasComment).toBe(true);
        for (let i = 0; i < infos.length; i++) {
          if (i !== keptIndex) expect(infos[i]?.hasGenerated).toBe(true);
        }

        // Check exact reported change counts: addedCount added, 0 changed!
        const lastEvent = env.events.at(-1);
        expect(lastEvent?.added).toBe(addedCount);
        expect(lastEvent?.changed).toBe(0);

        // One-step Undo removes only the additions and keeps the original paragraph intact.
        expect(await env.core.undoAgentChange(lastEvent?.step ?? "")).toBe("done");
        await env.client.settled();
        const afterUndo = blockInfo(env.editor);
        expect(afterUndo[0]?.id).toBe(USER_PARA_ID);
        expect(afterUndo[0]?.text).toBe(USER_PARA_TEXT);
        expect(afterUndo[0]?.hasLink).toBe(true);
        expect(afterUndo[0]?.hasComment).toBe(true);
      } finally {
        await env.close();
      }
    },
    30_000,
  );

  it("waiting: additions before/after keep Block untouched so Reject removes only additions", async () => {
    const added = "Key takeaway: funds are ready.";
    const env = await setup(
      [
        { type: "paragraph", attrs: { id: USER_PARA_ID }, content: USER_PARA_CONTENT },
        {
          type: "paragraph",
          attrs: { id: "p-rewrite" },
          content: [
            {
              type: "text",
              text: "This long second paragraph carries the majority of the note's existing user words so rewriting it causes the whole call to wait for the user.",
            },
          ],
        },
      ],
      false,
    );
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: `${added}\n\n${USER_PARA_TEXT}` },
        { paragraph: "¶2", text: "Completely replaced second paragraph." },
      ]);
      expect(res.structuredContent?.status).toBe("waiting");
      await env.client.settled();

      resolveInEditor(env.editor, "all", "reject");
      await env.client.settled();
      let infos = blockInfo(env.editor);
      expect(infos).toHaveLength(2);
      expect(infos[0]?.id).toBe(USER_PARA_ID);
      expect(infos[0]?.text).toBe(USER_PARA_TEXT);
      expect(infos[0]?.hasLink).toBe(true);
      expect(infos[0]?.hasComment).toBe(true);

      env.editor.commands.undo();
      await env.client.settled();
      resolveInEditor(env.editor, "all", "accept");
      await env.client.settled();
      infos = blockInfo(env.editor);
      expect(infos.slice(0, 2).map((b) => b.text)).toEqual([added, USER_PARA_TEXT]);
      expect(infos[0]?.hasGenerated).toBe(true);
      expect(infos[1]?.id).toBe(USER_PARA_ID);
      expect(infos[1]?.hasGenerated).toBe(false);
      expect(infos[1]?.hasLink).toBe(true);
      expect(infos[1]?.hasComment).toBe(true);
    } finally {
      await env.close();
    }
  }, 30_000);

  it("keeps the title (¶0) intact when a summary or bullet list is added under it", async () => {
    const titleBlock = {
      type: "heading",
      attrs: { id: TITLE_ID, level: 1 },
      content: [{ type: "text", text: "Annual Report" }],
    };

    // Case 1: summary paragraph under ¶0 (applied + Undo)
    const env1 = await setup([titleBlock], true);
    try {
      const read = await env1.read();
      const res = await env1.propose(String(read.structuredContent?.version), [
        { paragraph: "¶0", text: "# Annual Report\n\nThis report summarises Q4 results." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env1.client.settled();
      const infos = blockInfo(env1.editor).slice(0, 2);
      expect(infos[0]).toMatchObject({
        type: "heading",
        level: 1,
        id: TITLE_ID,
        text: "Annual Report",
        hasGenerated: false,
      });
      expect(infos[1]).toMatchObject({
        type: "paragraph",
        text: "This report summarises Q4 results.",
        hasGenerated: true,
      });
      expect(env1.events.at(-1)?.added).toBe(1);
      expect(env1.events.at(-1)?.changed).toBe(0);
      expect(await env1.core.undoAgentChange(env1.events.at(-1)?.step ?? "")).toBe("done");
      await env1.client.settled();
      expect(blockInfo(env1.editor)[0]?.id).toBe(TITLE_ID);
      expect(blockInfo(env1.editor)[1]?.id).toBe("anchor-1");
    } finally {
      await env1.close();
    }

    // Case 2: bullet list under ¶0 via replaces path (waiting + Reject + Accept)
    const env2 = await setup(
      [
        titleBlock,
        {
          type: "paragraph",
          attrs: { id: "p-rewrite-title" },
          content: [
            {
              type: "text",
              text: "This long body paragraph carries most of the existing user words so rewriting it causes the whole call to wait.",
            },
          ],
        },
      ],
      false,
    );
    try {
      const read = await env2.read();
      const res = await env2.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶0",
          text: "# Annual Report\n\n- Revenue rose in Q4.\n- Operating costs fell.",
        },
        { paragraph: "¶1", text: "Replaced body." },
      ]);
      expect(res.structuredContent?.status).toBe("waiting");
      await env2.client.settled();

      resolveInEditor(env2.editor, "all", "reject");
      await env2.client.settled();
      expect(blockInfo(env2.editor)).toHaveLength(2);
      expect(blockInfo(env2.editor)[0]?.id).toBe(TITLE_ID);

      env2.editor.commands.undo();
      await env2.client.settled();
      resolveInEditor(env2.editor, "all", "accept");
      await env2.client.settled();
      const infos = blockInfo(env2.editor);
      expect(infos[0]).toMatchObject({
        type: "heading",
        level: 1,
        id: TITLE_ID,
        text: "Annual Report",
        hasGenerated: false,
      });
      expect(infos).toHaveLength(4);
    } finally {
      await env2.close();
    }
  }, 45_000);

  it("keeps the unchanged list item when a list item is split in two (before or after)", async () => {
    const listBlock = {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              attrs: { id: LIST_ITEM_ID },
              content: [
                { type: "text", text: "Review " },
                { type: "text", text: "budget", marks: [{ type: "link", attrs: { href: HREF } }] },
                { type: "text", text: " figures." },
              ],
            },
          ],
        },
      ],
    };

    for (const [label, sent, keptIdx] of [
      ["after", "- Review budget figures.\n- Notify stakeholders.", 0],
      ["before", "- Prepare slides.\n- Review budget figures.", 1],
    ] as const) {
      const env = await setup([listBlock], true);
      try {
        const read = await env.read();
        const res = await env.propose(String(read.structuredContent?.version), [
          { paragraph: "¶1", text: sent },
        ]);
        expect(res.structuredContent?.status, label).toBe("applied");
        await env.client.settled();
        // Both items stay inside one bulletList; unchanged item keeps its id, link, and User ownership.
        expect(env.editor.state.doc.firstChild?.type.name, label).toBe("bulletList");
        expect(env.editor.state.doc.firstChild?.childCount, label).toBe(2);
        const infos = blockInfo(env.editor).slice(0, 2);
        expect(infos[keptIdx]?.id, label).toBe(LIST_ITEM_ID);
        expect(infos[keptIdx]?.hasLink, label).toBe(true);
        expect(infos[keptIdx]?.hasGenerated, label).toBe(false);
        expect(infos[1 - keptIdx]?.hasGenerated, label).toBe(true);

        expect(env.events.at(-1)?.added, label).toBe(1);
        expect(env.events.at(-1)?.changed, label).toBe(0);
        expect(await env.core.undoAgentChange(env.events.at(-1)?.step ?? ""), label).toBe("done");
        await env.client.settled();
        expect(env.editor.state.doc.firstChild?.childCount, label).toBe(1);
        expect(blockInfo(env.editor)[0]?.id, label).toBe(LIST_ITEM_ID);
      } finally {
        await env.close();
      }
    }
  }, 45_000);

  it("rewrites the closest small-edit Block in place (keeping id & unchanged words) and breaks ties by picking the first", async () => {
    // 1. Small edit beside an added paragraph before it
    const env1 = await setup(
      [{ type: "paragraph", attrs: { id: USER_PARA_ID }, content: USER_PARA_CONTENT }],
      true,
    );
    try {
      const read = await env1.read();
      const res = await env1.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: "Summary: approved.\n\nThe committee approved the budget in April.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env1.client.settled();
      const infos = blockInfo(env1.editor).slice(0, 2);
      expect(infos[0]).toMatchObject({ text: "Summary: approved.", hasGenerated: true });
      expect(infos[1]).toMatchObject({
        id: USER_PARA_ID,
        text: "The committee approved the budget in April.",
        hasLink: true,
        hasComment: true,
      });
      // Only "April" is AI-generated; "committee" and "budget" stay User text.
      const runs: { text: string; generated: boolean }[] = [];
      env1.editor.state.doc.child(1).descendants((n) => {
        if (n.isText) {
          runs.push({
            text: n.text ?? "",
            generated: n.marks.some((m) => m.type.name === "generated"),
          });
        }
      });
      expect(runs.find((r) => r.text.includes("committee"))?.generated).toBe(false);
      expect(runs.find((r) => r.text.includes("budget"))?.generated).toBe(false);
      expect(runs.find((r) => r.text.includes("April"))?.generated).toBe(true);
    } finally {
      await env1.close();
    }

    // 2. Two identical paragraphs sent: picks the FIRST as the kept Block.
    const env2 = await setup(
      [{ type: "paragraph", attrs: { id: USER_PARA_ID }, content: USER_PARA_CONTENT }],
      true,
    );
    try {
      const read = await env2.read();
      const res = await env2.propose(String(read.structuredContent?.version), [
        {
          paragraph: "¶1",
          text: `${USER_PARA_TEXT}\n\n${USER_PARA_TEXT}`,
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env2.client.settled();
      const infos = blockInfo(env2.editor).slice(0, 2);
      expect(infos[0]?.id).toBe(USER_PARA_ID);
      expect(infos[0]?.hasGenerated).toBe(false);
      expect(infos[1]?.id).not.toBe(USER_PARA_ID);
    } finally {
      await env2.close();
    }
  }, 45_000);
});
