import type { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import { matchSentenceRun } from "../../src/core/agents/droppedSentenceMatch";
import { POOL_WIN_SHARE } from "../../src/core/agents/movedKeeps";
import { createMovedSentenceIndex } from "../../src/core/agents/movedSentenceIndex";
import {
  type SourceBlock,
  type SourceSentence,
  stripMarkdownForMatch,
} from "../../src/core/agents/swappedBlocks";
import { CITATION_NODE, FOOTNOTE_NODE, GENERATED_MARK } from "../../src/core/api";
import { plainWordsOf } from "../../src/core/proposals/diff";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { sentenceSpans } from "../../src/shared/sentences";
import { harbours } from "../helpers/agentChanges";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

interface ToolAnswer {
  structuredContent?: Record<string, unknown>;
}

const ANCHOR = {
  type: "paragraph",
  attrs: { id: "anchor-pad" },
  content: [
    {
      type: "text",
      text: "Baseline padding paragraph kept untouched so swapped edits stay below the fifty percent hold threshold in every test case here. Another quiet sentence adds length so multi-paragraph moves also apply immediately without waiting for the User.",
    },
  ],
};

function runsInBlock(editor: Editor, blockIndex: number) {
  const block = editor.state.doc.child(blockIndex);
  const runs: { text: string; marks: string[] }[] = [];
  block.descendants((node) => {
    if (node.isText) {
      runs.push({
        text: node.text ?? "",
        marks: node.marks.map((m) => m.type.name).sort(),
      });
    }
    return true;
  });
  return runs;
}

function inlineNodeIds(editor: Editor, blockIndex: number, nodeType: string): string[] {
  const block = editor.state.doc.child(blockIndex);
  const ids: string[] = [];
  block.descendants((node) => {
    if (node.type.name === nodeType && typeof node.attrs.id === "string") {
      ids.push(node.attrs.id);
    }
    return true;
  });
  return ids;
}

async function setupNote(blocks: unknown[]) {
  const { core } = await startAgentsCore(replyingModel());
  const appliedSteps: string[] = [];
  core.on("agents.noteChanged", (ev) => {
    if (ev.kind === "changed" && ev.step) appliedSteps.push(ev.step);
  });
  const folder = await core.createLibraryGroup({ name: "P", description: "P" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "A", folderIds: [folder.id], propose: true });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ title: "N", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [...blocks, ANCHOR] as never);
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
  const undoLast = async () => {
    const step = appliedSteps.pop();
    if (!step) throw new Error("No applied agent step to undo.");
    const outcome = await core.undoAgentChange(step);
    expect(outcome).toBe("done");
    await client.settled();
  };
  const close = async () => {
    editor.destroy();
    await agent.close();
    core.close();
  };
  return { client, editor, read, propose, undoLast, close };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("Swapped and moved Blocks keep their own look, sources, and User ownership", () => {
  it("Chinese swap: neither paragraph borrows bold from the other and neither is marked as AI text", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "zh-1" },
        content: [
          { type: "text", text: "第一台吊机", marks: [{ type: "bold" }] },
          { type: "text", text: "三月到货，" },
          { type: "text", text: "第二台吊机", marks: [{ type: "bold" }] },
          { type: "text", text: "六月到货。" },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "zh-2" },
        content: [{ type: "text", text: "两台新吊机通过负载测试后，旧吊机由驳船运走。" }],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "两台新吊机通过负载测试后，旧吊机由驳船运走。" },
        { paragraph: "¶2", text: "**第一台吊机**三月到货，**第二台吊机**六月到货。" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      const first = runsInBlock(env.editor, 0);
      expect(first).toEqual([{ text: "两台新吊机通过负载测试后，旧吊机由驳船运走。", marks: [] }]);

      const second = runsInBlock(env.editor, 1);
      expect(second).toEqual([
        { text: "第一台吊机", marks: ["bold"] },
        { text: "三月到货，", marks: [] },
        { text: "第二台吊机", marks: ["bold"] },
        { text: "六月到货。", marks: [] },
      ]);

      await env.undoLast();
      expect(env.editor.state.doc.child(0).textContent).toBe(
        "第一台吊机三月到货，第二台吊机六月到货。",
      );
      expect(env.editor.state.doc.child(1).textContent).toBe(
        "两台新吊机通过负载测试后，旧吊机由驳船运走。",
      );
    } finally {
      await env.close();
    }
  });

  it("English swap keeps each paragraph's own bold, highlight, Citation, footnote, and User ownership", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "en-1" },
        content: [
          { type: "text", text: "The " },
          { type: "text", text: "first crane", marks: [{ type: "bold" }] },
          { type: "text", text: " arrives in " },
          { type: "text", text: "March", marks: [{ type: "highlight" }] },
          { type: "text", text: " " },
          { type: CITATION_NODE, attrs: { ...harbours, id: "cit-crane-1" } },
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "en-2" },
        content: [
          { type: "text", text: "After load testing, the old crane leaves by barge " },
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "fn-barge-1" },
            content: [{ type: "text", text: "Confirmed by the harbour master." }],
          },
          { type: "text", text: "." },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "After load testing, the old crane leaves by barge [note:1]." },
        { paragraph: "¶2", text: "The **first crane** arrives in March [kept:1]." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      const firstRuns = runsInBlock(env.editor, 0);
      expect(firstRuns.some((r) => r.marks.includes("bold"))).toBe(false);
      expect(firstRuns.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(inlineNodeIds(env.editor, 0, FOOTNOTE_NODE)).toEqual(["fn-barge-1"]);
      expect(inlineNodeIds(env.editor, 0, CITATION_NODE)).toEqual([]);

      const secondRuns = runsInBlock(env.editor, 1);
      expect(secondRuns.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(secondRuns.find((r) => r.text.includes("first crane"))?.marks).toEqual(["bold"]);
      expect(secondRuns.find((r) => r.text.includes("March"))?.marks).toEqual(["highlight"]);
      expect(inlineNodeIds(env.editor, 1, CITATION_NODE)).toEqual(["cit-crane-1"]);
      expect(inlineNodeIds(env.editor, 1, FOOTNOTE_NODE)).toEqual([]);

      await env.undoLast();
      expect(inlineNodeIds(env.editor, 0, CITATION_NODE)).toEqual(["cit-crane-1"]);
      expect(inlineNodeIds(env.editor, 1, FOOTNOTE_NODE)).toEqual(["fn-barge-1"]);
    } finally {
      await env.close();
    }
  });

  it("moves a paragraph three places up and keeps every paragraph's own look and User ownership", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "r1" },
        content: [
          { type: "text", text: "Section one", marks: [{ type: "bold" }] },
          { type: "text", text: " covers port access." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "r2" },
        content: [
          { type: "text", text: "Section two covers " },
          { type: "text", text: "customs clearance", marks: [{ type: "highlight" }] },
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "r3" },
        content: [{ type: "text", text: "Section three covers berth allocation." }],
      },
      {
        type: "paragraph",
        attrs: { id: "r4" },
        content: [
          { type: "text", text: "Section four covers " },
          {
            type: "text",
            text: "pilotage fees",
            marks: [{ type: "link", attrs: { href: "https://port.example/fees" } }],
          },
          { type: "text", text: "." },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Section four covers pilotage fees." },
        { paragraph: "¶2", text: "**Section one** covers port access." },
        { paragraph: "¶3", text: "Section two covers customs clearance." },
        { paragraph: "¶4", text: "Section three covers berth allocation." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      for (let i = 0; i < 4; i++) {
        expect(runsInBlock(env.editor, i).some((r) => r.marks.includes(GENERATED_MARK))).toBe(
          false,
        );
      }
      expect(runsInBlock(env.editor, 0).find((r) => r.text.includes("pilotage"))?.marks).toEqual([
        "link",
      ]);
      expect(runsInBlock(env.editor, 0).some((r) => r.marks.includes("bold"))).toBe(false);
      expect(runsInBlock(env.editor, 1).find((r) => r.text.includes("Section one"))?.marks).toEqual(
        ["bold"],
      );
      expect(
        runsInBlock(env.editor, 2).find((r) => r.text.includes("customs clearance"))?.marks,
      ).toEqual(["highlight"]);
      expect(runsInBlock(env.editor, 3)).toEqual([
        { text: "Section three covers berth allocation.", marks: [] },
      ]);

      await env.undoLast();
      expect(env.editor.state.doc.child(0).textContent).toBe("Section one covers port access.");
      expect(env.editor.state.doc.child(3).textContent).toBe("Section four covers pilotage fees.");
    } finally {
      await env.close();
    }
  });

  it("swaps two paragraphs while a third is edited in the same call", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "m1" },
        content: [
          { type: "text", text: "Harbour", marks: [{ type: "bold" }] },
          { type: "text", text: " dredging finishes in April." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "m2" },
        content: [{ type: "text", text: "Quay lighting passes inspection in May." }],
      },
      {
        type: "paragraph",
        attrs: { id: "m3" },
        content: [{ type: "text", text: "Final handover happens in June." }],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Quay lighting passes inspection in May." },
        { paragraph: "¶2", text: "**Harbour** dredging finishes in April." },
        { paragraph: "¶3", text: "Final handover happens in late July." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(runsInBlock(env.editor, 0)).toEqual([
        { text: "Quay lighting passes inspection in May.", marks: [] },
      ]);
      expect(runsInBlock(env.editor, 1)).toEqual([
        { text: "Harbour", marks: ["bold"] },
        { text: " dredging finishes in April.", marks: [] },
      ]);
      const third = runsInBlock(env.editor, 2);
      expect(third.find((r) => r.text.includes("Final handover"))?.marks).toEqual([]);
      expect(third.find((r) => r.text.includes("late July"))?.marks).toContain(GENERATED_MARK);

      await env.undoLast();
      expect(env.editor.state.doc.child(0).textContent).toBe("Harbour dredging finishes in April.");
      expect(env.editor.state.doc.child(2).textContent).toBe("Final handover happens in June.");
    } finally {
      await env.close();
    }
  });

  it("swaps two headings and keeps each heading's own look and User ownership", async () => {
    const env = await setupNote([
      {
        type: "heading",
        attrs: { id: "doc-title", level: 1 },
        content: [{ type: "text", text: "Harbour report" }],
      },
      {
        type: "heading",
        attrs: { id: "h1", level: 2 },
        content: [
          { type: "text", text: "Schedule", marks: [{ type: "bold" }] },
          { type: "text", text: " overview" },
        ],
      },
      {
        type: "heading",
        attrs: { id: "h2", level: 2 },
        content: [{ type: "text", text: "Budget overview" }],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "## Budget overview" },
        { paragraph: "¶2", text: "## **Schedule** overview" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(env.editor.state.doc.child(1).type.name).toBe("heading");
      expect(env.editor.state.doc.child(2).type.name).toBe("heading");
      expect(runsInBlock(env.editor, 1)).toEqual([{ text: "Budget overview", marks: [] }]);
      expect(runsInBlock(env.editor, 2)).toEqual([
        { text: "Schedule", marks: ["bold"] },
        { text: " overview", marks: [] },
      ]);

      await env.undoLast();
      expect(env.editor.state.doc.child(1).textContent).toBe("Schedule overview");
      expect(env.editor.state.doc.child(2).textContent).toBe("Budget overview");
    } finally {
      await env.close();
    }
  });

  it("swaps a paragraph with a list cleanly, keeping each one's block type, look, and User ownership", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "p-lead" },
        content: [
          { type: "text", text: "Summary", marks: [{ type: "bold" }] },
          { type: "text", text: " of the harbour works." },
        ],
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "li-1" },
                content: [
                  { type: "text", text: "Dredge the " },
                  { type: "text", text: "north channel", marks: [{ type: "highlight" }] },
                ],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "li-2" },
                content: [{ type: "text", text: "Install shore power" }],
              },
            ],
          },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- Dredge the north channel\n- Install shore power" },
        { paragraph: "¶2", text: "**Summary** of the harbour works." },
        { paragraph: "¶3", remove: true },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(env.editor.state.doc.child(0).type.name).toBe("bulletList");
      expect(env.editor.state.doc.child(1).type.name).toBe("paragraph");

      const listRuns = runsInBlock(env.editor, 0);
      expect(listRuns.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(listRuns.some((r) => r.marks.includes("bold"))).toBe(false);
      expect(listRuns.find((r) => r.text.includes("north channel"))?.marks).toEqual(["highlight"]);

      const paraRuns = runsInBlock(env.editor, 1);
      expect(paraRuns).toEqual([
        { text: "Summary", marks: ["bold"] },
        { text: " of the harbour works.", marks: [] },
      ]);

      await env.undoLast();
      expect(env.editor.state.doc.child(0).type.name).toBe("paragraph");
      expect(env.editor.state.doc.child(1).type.name).toBe("bulletList");
    } finally {
      await env.close();
    }
  });

  it("swaps two headings of different levels (## and ###), keeping each look and User ownership", async () => {
    const env = await setupNote([
      {
        type: "heading",
        attrs: { id: "doc-title", level: 1 },
        content: [{ type: "text", text: "Report" }],
      },
      {
        type: "heading",
        attrs: { id: "h-two", level: 2 },
        content: [
          { type: "text", text: "Capital", marks: [{ type: "bold" }] },
          { type: "text", text: " expenditure" },
        ],
      },
      {
        type: "heading",
        attrs: { id: "h-three", level: 3 },
        content: [
          { type: "text", text: "Operating " },
          { type: "text", text: "reserves", marks: [{ type: "highlight" }] },
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "### Operating reserves" },
        { paragraph: "¶2", text: "## **Capital** expenditure" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(env.editor.state.doc.child(1).attrs.level).toBe(3);
      expect(env.editor.state.doc.child(2).attrs.level).toBe(2);
      expect(runsInBlock(env.editor, 1).some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(runsInBlock(env.editor, 1).some((r) => r.marks.includes("bold"))).toBe(false);
      expect(runsInBlock(env.editor, 1).find((r) => r.text.includes("reserves"))?.marks).toEqual([
        "highlight",
      ]);
      expect(runsInBlock(env.editor, 2).some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(runsInBlock(env.editor, 2).find((r) => r.text.includes("Capital"))?.marks).toEqual([
        "bold",
      ]);

      await env.undoLast();
      expect(env.editor.state.doc.child(1).attrs.level).toBe(2);
      expect(env.editor.state.doc.child(2).attrs.level).toBe(3);
    } finally {
      await env.close();
    }
  });

  it("keeps donor look and marks only the changed word AI when a swapped paragraph is also lightly edited", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "ed-1" },
        content: [
          { type: "text", text: "The " },
          { type: "text", text: "north crane", marks: [{ type: "bold" }] },
          { type: "text", text: " arrives in " },
          { type: "text", text: "March", marks: [{ type: "highlight" }] },
          { type: "text", text: " for berth two." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "ed-2" },
        content: [{ type: "text", text: "Old cranes leave by barge after full load testing." }],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Old cranes leave by barge after full load testing." },
        // Dropped ** on north crane AND changed berth two -> berth four
        { paragraph: "¶2", text: "The north crane arrives in March for berth four." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(runsInBlock(env.editor, 0)).toEqual([
        { text: "Old cranes leave by barge after full load testing.", marks: [] },
      ]);
      const second = runsInBlock(env.editor, 1);
      expect(second.find((r) => r.text.includes("north crane"))?.marks).toEqual(["bold"]);
      expect(second.find((r) => r.text.includes("March"))?.marks).toEqual(["highlight"]);
      expect(second.find((r) => r.text.includes("four"))?.marks).toContain(GENERATED_MARK);
    } finally {
      await env.close();
    }
  });

  it("consumes moved source tokens only once when a removed paragraph is duplicated twice", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "dup-1" },
        content: [
          {
            type: "text",
            text: "Harbour crane contract signed in March.",
            marks: [{ type: "highlight" }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "dup-2" },
        content: [{ type: "text", text: "Baseline line kept untouched." }],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        {
          paragraph: "¶2+",
          text: "Harbour crane contract signed in March.\n\nHarbour crane contract signed in March.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      const firstCopy = runsInBlock(env.editor, 1);
      const secondCopy = runsInBlock(env.editor, 2);
      expect(firstCopy.some((r) => r.marks.includes("highlight"))).toBe(true);
      expect(firstCopy.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(secondCopy.some((r) => r.marks.includes("highlight"))).toBe(false);
      expect(secondCopy.some((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
    } finally {
      await env.close();
    }
  });

  it("keeps donor look, User ownership, and comment on the first copy only across moved+partly-moved and separate additions", async () => {
    // 1. One addition: wholly moved block S followed by partly moved block S + extra sentence
    const env1 = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "mp-1" },
        content: [
          {
            type: "text",
            text: "Harbour crane contract signed in March.",
            marks: [{ type: "highlight" }, { type: "comment", attrs: { id: "cm-mp1" } }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "mp-2" },
        content: [{ type: "text", text: "Baseline line kept untouched." }],
      },
    ]);
    try {
      const read = await env1.read();
      const res = await env1.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        {
          paragraph: "¶2+",
          text: "Harbour crane contract signed in March.\n\nHarbour crane contract signed in March. Extra closing note added here.",
        },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env1.client.settled();

      const first = runsInBlock(env1.editor, 1);
      const second = runsInBlock(env1.editor, 2);
      expect(first.some((r) => r.marks.includes("highlight"))).toBe(true);
      expect(first.some((r) => r.marks.includes("comment"))).toBe(true);
      expect(first.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(second.some((r) => r.marks.includes("highlight"))).toBe(false);
      expect(second.some((r) => r.marks.includes("comment"))).toBe(false);
      expect(second.some((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
    } finally {
      await env1.close();
    }

    // 2. Two separate additions reusing the same commented donor
    const env2 = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "sa-1" },
        content: [
          {
            type: "text",
            text: "Harbour crane contract signed in March.",
            marks: [{ type: "highlight" }, { type: "comment", attrs: { id: "cm-sa1" } }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "sa-2" },
        content: [{ type: "text", text: "First anchor paragraph." }],
      },
      {
        type: "paragraph",
        attrs: { id: "sa-3" },
        content: [{ type: "text", text: "Second anchor paragraph." }],
      },
    ]);
    try {
      const read = await env2.read();
      const res = await env2.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶2+", text: "Harbour crane contract signed in March." },
        { paragraph: "¶3+", text: "Harbour crane contract signed in March." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env2.client.settled();

      const copy1 = runsInBlock(env2.editor, 1);
      const copy2 = runsInBlock(env2.editor, 3);
      expect(copy1.some((r) => r.marks.includes("highlight"))).toBe(true);
      expect(copy1.some((r) => r.marks.includes("comment"))).toBe(true);
      expect(copy1.some((r) => r.marks.includes(GENERATED_MARK))).toBe(false);
      expect(copy2.some((r) => r.marks.includes("highlight"))).toBe(false);
      expect(copy2.some((r) => r.marks.includes("comment"))).toBe(false);
      expect(copy2.some((r) => r.marks.includes(GENERATED_MARK))).toBe(true);
    } finally {
      await env2.close();
    }
  });

  it("does not copy replaced-target comments onto a heading sourced from another paragraph", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "cm-1" },
        content: [
          {
            type: "text",
            text: "First crane arrives in March.",
            marks: [{ type: "comment", attrs: { id: "c-1" } }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "cm-2" },
        content: [{ type: "text", text: "Barge removes the old crane." }],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "## Barge removes the old crane." },
        { paragraph: "¶2", text: "First crane arrives in March." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(runsInBlock(env.editor, 0).some((r) => r.marks.includes("comment"))).toBe(false);
      expect(runsInBlock(env.editor, 1).some((r) => r.marks.includes("comment"))).toBe(true);
    } finally {
      await env.close();
    }
  });

  it("preserves untouched nested lists when swapping a paragraph with a one-item list lead", async () => {
    const env = await setupNote([
      {
        type: "paragraph",
        attrs: { id: "np-1" },
        content: [{ type: "text", text: "Summary paragraph text." }],
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "nl-1" },
                content: [{ type: "text", text: "Lead bullet item." }],
              },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "nl-child" },
                        content: [{ type: "text", text: "Untouched nested detail." }],
                      },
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
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Lead bullet item." },
        { paragraph: "¶2", text: "Summary paragraph text." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(env.editor.state.doc.textContent).toContain("Untouched nested detail.");
    } finally {
      await env.close();
    }
  });
});

function bruteForceMatchMoved(
  targetAt: number | null,
  ownSentences: readonly SourceSentence[],
  newText: string,
  allSources: readonly SourceBlock[],
) {
  const shareOf = (oldWords: readonly string[], newWords: readonly string[]) => {
    if (oldWords.length === 0 || newWords.length === 0) return 0;
    const m = matchSentenceRun(oldWords, {
      ownerAt: null,
      words: newWords,
      used: new Array<boolean>(newWords.length).fill(false),
    });
    return m ? m.matchedOutIndices.length / Math.max(oldWords.length, newWords.length) : 0;
  };
  const cleaned = stripMarkdownForMatch(newText).trim();
  const rawSpans = sentenceSpans(cleaned);
  const spans = rawSpans.length > 0 ? rawSpans : [{ from: 0, to: cleaned.length }];
  const matchedSet = new Set<SourceBlock>();
  const usedSentences = new Set<SourceSentence>();
  const matchedSources: number[] = [];
  const bySentence: (string | null)[] = [];
  let nonEmpty = 0;
  let otherCount = 0;
  for (const span of spans) {
    const piece = cleaned.slice(span.from, span.to).trim();
    const newWords = plainWordsOf(piece);
    if (newWords.length === 0) continue;
    nonEmpty += 1;
    let ownBest = 0;
    for (const own of ownSentences) {
      const s = shareOf(own.words, newWords);
      if (s > ownBest) ownBest = s;
    }
    let best: { source: SourceBlock; sentence: SourceSentence; share: number } | null = null;
    for (const src of allSources) {
      if (src.at === targetAt) continue;
      for (const sent of src.sentences) {
        if (usedSentences.has(sent)) continue;
        const s = shareOf(sent.words, newWords);
        if (s >= POOL_WIN_SHARE && s > ownBest && (!best || s > best.share)) {
          best = { source: src, sentence: sent, share: s };
        }
      }
    }
    if (best) {
      otherCount += 1;
      usedSentences.add(best.sentence);
      if (!matchedSet.has(best.source)) {
        matchedSet.add(best.source);
        matchedSources.push(best.source.at);
      }
      bySentence.push(best.sentence.plain);
    } else {
      bySentence.push(null);
    }
  }
  return {
    hasAnyOther: otherCount > 0,
    allFromOther: nonEmpty > 0 && otherCount === nonEmpty,
    matchedSources,
    bySentence,
  };
}

function fakeSourceBlock(at: number, texts: readonly string[]): SourceBlock {
  const sentences: SourceSentence[] = texts.map((plain, idx) => {
    const words = plainWordsOf(plain);
    return {
      plain,
      words,
      tokens: [{ key: `b${at}:s${idx}`, text: plain }],
    };
  });
  return {
    at,
    element: null as never,
    kind: "paragraph",
    selection: { plain: texts.join(" "), segments: [] } as never,
    keeps: { selection: { citations: [], footnotes: [], figures: [] }, named: new Set() },
    sentences,
    allTokens: sentences.flatMap((s) => s.tokens),
  };
}

describe("MovedSentenceIndex equivalence and bounded diff work", () => {
  it("matches the brute-force loop on 240 seeded English and Chinese sentences (exact, edited, swapped, and tied)", () => {
    let state = 1337;
    const rnd = (n: number) => {
      state = (state * 48271) % 2147483647;
      return state % n;
    };
    const enWords =
      "harbour crane contract supplier delivery june july budget review schedule cost ferry terminal quay engineer survey report risk permit barge steel concrete lighting cable power meter yard crew safety audit invoice payment".split(
        " ",
      );
    const zhWords = [
      "吊机",
      "码头",
      "预算",
      "合同",
      "驳船",
      "工期",
      "检测",
      "钢材",
      "电力",
      "照明",
      "安全",
      "验收",
      "交付",
      "审计",
      "维护",
      "成本",
      "船员",
      "培训",
      "方案",
      "计划",
      "设备",
      "泊位",
      "港口",
      "运输",
    ];
    const makeEn = (id: number) => {
      const len = 8 + rnd(7);
      const words = Array.from({ length: len }, () => enWords[rnd(enWords.length)] as string);
      return `${words[0]?.[0]?.toUpperCase()}${words[0]?.slice(1)} ${words.slice(1).join(" ")} ${id}.`;
    };
    const makeZh = (id: number) => {
      const len = 6 + rnd(5);
      const words = Array.from({ length: len }, () => zhWords[rnd(zhWords.length)] as string);
      return `${words.join("")}第${id}项。`;
    };

    const blocks: SourceBlock[] = [];
    const blockTexts: string[][] = [];
    for (let b = 0; b < 60; b++) {
      const isZh = b >= 30;
      // Intentionally duplicate one sentence across two blocks to exercise tie-breaking order
      const sents = Array.from({ length: 4 }, (_, j) =>
        b === 12 && j === 0
          ? (blockTexts[3]?.[0] ?? makeEn(b * 10 + j))
          : b === 42 && j === 0
            ? (blockTexts[33]?.[0] ?? makeZh(b * 10 + j))
            : isZh
              ? makeZh(b * 10 + j)
              : makeEn(b * 10 + j),
      );
      blockTexts.push(sents);
      blocks.push(fakeSourceBlock(b, sents));
    }

    const mutateEn = (s: string, drops: number) => {
      const body = s.slice(0, -1).split(" ");
      for (let d = 0; d < drops && body.length > 3; d++) {
        const pos = rnd(body.length);
        if (rnd(2) === 0) body[pos] = enWords[rnd(enWords.length)] as string;
        else body.splice(pos, 1);
      }
      return `${body.join(" ")}.`;
    };
    const mutateZh = (s: string, drops: number) => {
      const chars = [...s.slice(0, -1)];
      for (let d = 0; d < drops && chars.length > 4; d++) {
        const pos = rnd(chars.length);
        if (rnd(2) === 0) chars[pos] = zhWords[rnd(zhWords.length)]?.[0] ?? "新";
        else chars.splice(pos, 1);
      }
      return `${chars.join("")}。`;
    };

    const index = createMovedSentenceIndex(blocks);
    for (let b = 0; b < blocks.length; b++) {
      const isZh = b >= 30;
      const donorIdx = isZh ? 30 + ((b - 30 + 7) % 30) : (b + 7) % 30;
      const ownTexts = blockTexts[b] ?? [];
      const donorTexts = blockTexts[donorIdx] ?? [];
      const newSents = [0, 1, 2, 3].map((j) => {
        const mode = (b + j) % 6;
        if (mode === 0) return ownTexts[j] as string;
        if (mode === 1) return donorTexts[j] as string;
        if (mode === 2) {
          return isZh ? mutateZh(donorTexts[j] as string, 2) : mutateEn(donorTexts[j] as string, 2);
        }
        if (mode === 3) {
          return isZh ? mutateZh(donorTexts[j] as string, 5) : mutateEn(donorTexts[j] as string, 5);
        }
        if (mode === 4) {
          return isZh ? mutateZh(ownTexts[j] as string, 2) : mutateEn(ownTexts[j] as string, 2);
        }
        return isZh ? makeZh(9000 + b * 10 + j) : makeEn(9000 + b * 10 + j);
      });
      const newText = newSents.join(isZh ? "" : " ");
      const own = blocks[b]?.sentences ?? [];
      const expected = bruteForceMatchMoved(b, own, newText, blocks);
      const actual = index.match(b, own, newText);
      expect(actual.hasAnyOther).toBe(expected.hasAnyOther);
      expect(actual.allFromOther).toBe(expected.allFromOther);
      expect(actual.matchedSources.map((s) => s.at)).toEqual(expected.matchedSources);
      expect(actual.bySentence.map((entry) => entry.tokens?.[0]?.text ?? null)).toEqual(
        expected.bySentence,
      );
    }
  });

  it("bounds word-diff calls to a small multiple of sentences on 120-paragraph calls and caches repeats", () => {
    const vocab =
      "harbour crane contract supplier delivery June July budget review schedule cost ferry terminal quay engineer survey report change order risk insurance permit noise traffic barge steel concrete paint lighting cable power meter storage yard gate shift crew training safety audit invoice payment penalty warranty spare part repair".split(
        " ",
      );
    let seed = 127;
    const rnd = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const makeSent = (k: number) => {
      const n = 12 + rnd(10);
      const words = Array.from({ length: n }, () => vocab[rnd(vocab.length)] as string);
      return `${words[0]?.[0]?.toUpperCase()}${words[0]?.slice(1)} ${words.slice(1).join(" ")} ${k}.`;
    };
    const count = 120;
    const paraSents = Array.from({ length: count }, (_, i) =>
      Array.from({ length: 5 }, (_, j) => makeSent(i * 10 + j)),
    );
    const sources = paraSents.map((sents, i) => fakeSourceBlock(i, sents));
    const totalSentences = count * 5;

    // 1. One word changed in each of 120 paragraphs (600 sentences; brute force would run ~360,000 diffs)
    const idxWord = createMovedSentenceIndex(sources);
    const wordTexts = paraSents.map((sents) => sents.join(" ").replace(/^\w+/, "Updated"));
    for (let i = 0; i < count; i++) {
      idxWord.match(i, sources[i]?.sentences ?? [], wordTexts[i] as string);
    }
    const diffsAfterFirstPass = idxWord.diffCount;
    expect(diffsAfterFirstPass).toBeLessThanOrEqual(totalSentences * 2);

    // Repeating all 120 queries (e.g. detectSwappedListToPlain -> rewrite -> resolveMovedBlockSources) hits cache with 0 new diffs
    for (let i = 0; i < count; i++) {
      idxWord.match(i, sources[i]?.sentences ?? [], wordTexts[i] as string);
    }
    expect(idxWord.diffCount).toBe(diffsAfterFirstPass);

    // 2. All 120 paragraphs rewritten with fresh sentences
    const idxNew = createMovedSentenceIndex(sources);
    for (let i = 0; i < count; i++) {
      const fresh = Array.from({ length: 5 }, (_, j) => makeSent((i + 500) * 10 + j)).join(" ");
      idxNew.match(i, sources[i]?.sentences ?? [], fresh);
    }
    expect(idxNew.diffCount).toBeLessThanOrEqual(totalSentences * 2);

    // 3. All 120 paragraphs moved by 7 places (exact-match fast path: 0 diffs)
    const idxSwap = createMovedSentenceIndex(sources);
    for (let i = 0; i < count; i++) {
      const movedText = (paraSents[(i + 7) % count] ?? []).join(" ");
      const plan = idxSwap.match(i, sources[i]?.sentences ?? [], movedText);
      expect(plan.allFromOther).toBe(true);
    }
    expect(idxSwap.diffCount).toBe(0);
  });
});
