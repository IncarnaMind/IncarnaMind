import type { Editor, JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { beforeAll, describe, expect, it } from "vitest";
import { BLOCK_ID_ATTRIBUTE, GENERATED_MARK } from "../../src/core/api";
import { drawnMarkers } from "../../src/renderer/src/editor/numbering";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { TURN_INTO } from "../../src/renderer/src/editor/selectionCommands";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { boundEditor, headlessEditor } from "../helpers/editor";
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
      text: "Baseline padding paragraph kept untouched so edits stay below the fifty percent hold threshold in every test case here. Another quiet sentence adds length so multi-item lists also apply at once without waiting.",
    },
  ],
};

const para = (
  id: string,
  text: string,
  marks?: { type: string; attrs?: Record<string, unknown> }[],
): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text, ...(marks ? { marks } : {}) }],
});

const item = (id: string, text: string, ...nested: JSONContent[]): JSONContent => ({
  type: "listItem",
  content: [para(id, text), ...nested],
});

const taskItem = (
  id: string,
  text: string,
  checked = false,
  ...nested: JSONContent[]
): JSONContent => ({
  type: "taskItem",
  attrs: { checked },
  content: [para(id, text), ...nested],
});

const markersOf = (editor: Editor) => drawnMarkers(editor.state.doc).map((each) => each.marker);

function generatedTexts(editor: Editor): string[] {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((m) => m.type.name === GENERATED_MARK)) {
      found.push(node.text ?? "");
    }
    return true;
  });
  return found;
}

function paragraphIdsByText(editor: Editor): Map<string, string | null> {
  const map = new Map<string, string | null>();
  editor.state.doc.descendants((node) => {
    if (node.type.name === "paragraph") {
      const id = node.attrs[BLOCK_ID_ATTRIBUTE];
      map.set(node.textContent, typeof id === "string" ? id : null);
    }
    return true;
  });
  return map;
}

function caretIn(editor: Editor, words: string) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text?.includes(words)) {
      at = pos + node.text.indexOf(words);
    }
    return at < 0;
  });
  if (at < 0) throw new Error(`No "${words}".`);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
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

describe("AI list kind conversions", () => {
  it("turns bullets into one numbered list 1. 2. 3., keeping User ownership, item ids, and single Undo", async () => {
    const env = await setupNote([
      {
        type: "bulletList",
        content: [
          item("c1", "New crane: 320,000 euros"),
          item("c2", "Quay repairs: 85,000 euros"),
          item("c3", "Training for the crews: 12,000 euros"),
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. New crane: 320,000 euros" },
        { paragraph: "¶2", text: "2. Quay repairs: 85,000 euros" },
        { paragraph: "¶3", text: "3. Training for the crews: 12,000 euros" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      const top = env.editor.getJSON().content ?? [];
      expect(top[0]?.type).toBe("orderedList");
      expect(top[0]?.content?.length).toBe(3);
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3."]);
      expect(generatedTexts(env.editor)).toEqual([]);

      const ids = paragraphIdsByText(env.editor);
      expect(ids.get("New crane: 320,000 euros")).toBe("c1");
      expect(ids.get("Quay repairs: 85,000 euros")).toBe("c2");
      expect(ids.get("Training for the crews: 12,000 euros")).toBe("c3");

      await env.undoLast();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("bulletList");
      expect(markersOf(env.editor)).toEqual([]);
      const undoneIds = paragraphIdsByText(env.editor);
      expect(undoneIds.get("New crane: 320,000 euros")).toBe("c1");
      expect(undoneIds.get("Quay repairs: 85,000 euros")).toBe("c2");
      expect(undoneIds.get("Training for the crews: 12,000 euros")).toBe("c3");
    } finally {
      await env.close();
    }
  });

  it("converts numbered to bullets and back, bullets to checklist and back, and ticked list to numbers", async () => {
    const env = await setupNote([
      {
        type: "orderedList",
        content: [item("n1", "First item"), item("n2", "Second item"), item("n3", "Third item")],
      },
    ]);
    try {
      // Numbered -> bullets
      let read = await env.read();
      let res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- First item" },
        { paragraph: "¶2", text: "- Second item" },
        { paragraph: "¶3", text: "- Third item" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("bulletList");
      expect(env.editor.getJSON().content?.[0]?.content?.length).toBe(3);
      expect(generatedTexts(env.editor)).toEqual([]);
      expect(paragraphIdsByText(env.editor).get("First item")).toBe("n1");
      expect(paragraphIdsByText(env.editor).get("Third item")).toBe("n3");

      // Bullets -> checklist (with mixed ticks)
      read = await env.read();
      res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- [x] First item" },
        { paragraph: "¶2", text: "- [ ] Second item" },
        { paragraph: "¶3", text: "- [x] Third item" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("taskList");
      expect(generatedTexts(env.editor)).toEqual([]);
      expect(paragraphIdsByText(env.editor).get("Second item")).toBe("n2");

      // Ticked checklist -> numbers
      read = await env.read();
      res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. First item" },
        { paragraph: "¶2", text: "2. Second item" },
        { paragraph: "¶3", text: "3. Third item" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("orderedList");
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3."]);
      expect(generatedTexts(env.editor)).toEqual([]);
      expect(paragraphIdsByText(env.editor).get("First item")).toBe("n1");

      // Undo returns the ticked checklist in one step
      await env.undoLast();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("taskList");
      const tasks = (env.editor.getJSON().content?.[0]?.content ?? []) as JSONContent[];
      expect(tasks.map((t) => t.attrs?.checked)).toEqual([true, false, true]);

      // Checklist -> bullets
      read = await env.read();
      res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- First item" },
        { paragraph: "¶2", text: "- Second item" },
        { paragraph: "¶3", text: "- Third item" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("bulletList");
      expect(generatedTexts(env.editor)).toEqual([]);
    } finally {
      await env.close();
    }
  });

  it("converts only item 2 of 1 A, 2 B, 3 C, 4 D to a bullet so C and D continue as 2 and 3", async () => {
    const env = await setupNote([
      {
        type: "orderedList",
        content: [
          item("pA", "Alpha"),
          item("pB", "Beta"),
          item("pC", "Gamma"),
          item("pD", "Delta"),
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶2", text: "- Beta" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      const top = (env.editor.getJSON().content ?? []).slice(0, 3);
      expect(top.map((n) => n.type)).toEqual(["orderedList", "bulletList", "orderedList"]);
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3."]);
      expect(generatedTexts(env.editor)).toEqual([]);

      const ids = paragraphIdsByText(env.editor);
      expect(ids.get("Alpha")).toBe("pA");
      expect(ids.get("Beta")).toBe("pB");
      expect(ids.get("Gamma")).toBe("pC");
      expect(ids.get("Delta")).toBe("pD");

      await env.undoLast();
      const undone = env.editor.getJSON().content ?? [];
      expect(undone[0]?.type).toBe("orderedList");
      expect(undone[0]?.content?.length).toBe(4);
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3.", "4."]);
    } finally {
      await env.close();
    }
  });

  it("preserves nested list under item 2 and supports converting inner or both outer and inner lists", async () => {
    const env = await setupNote([
      {
        type: "bulletList",
        content: [
          item("o1", "Outer one"),
          item("o2", "Outer two", {
            type: "bulletList",
            content: [item("i1", "Inner one"), item("i2", "Inner two")],
          }),
          item("o3", "Outer three"),
        ],
      },
    ]);
    try {
      // Convert outer only, keeping nested list intact
      let read = await env.read();
      let res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. Outer one" },
        { paragraph: "¶2", text: "2. Outer two" },
        { paragraph: "¶5", text: "3. Outer three" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3."]);
      expect(generatedTexts(env.editor)).toEqual([]);
      const outer = env.editor.getJSON().content?.[0] as JSONContent | undefined;
      expect(outer?.type).toBe("orderedList");
      expect((outer?.content?.[1] as JSONContent | undefined)?.content?.[1]?.type).toBe(
        "bulletList",
      );
      expect(paragraphIdsByText(env.editor).get("Inner one")).toBe("i1");

      // Now turn outer item 2 (holding nested list) back to bullet -> outer item 3 continues as 2.
      read = await env.read();
      res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶2", text: "- Outer two" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(markersOf(env.editor)).toEqual(["1.", "2."]);
      const splitTop = (env.editor.getJSON().content ?? []).slice(0, 3) as JSONContent[];
      expect(splitTop.map((n) => n.type)).toEqual(["orderedList", "bulletList", "orderedList"]);
      expect((splitTop[1]?.content?.[0] as JSONContent | undefined)?.content?.[1]?.type).toBe(
        "bulletList",
      );

      // Undo back to original bullet list, then convert BOTH outer and inner to numbered in one call
      await env.undoLast();
      await env.undoLast();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("bulletList");

      read = await env.read();
      res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. Outer one" },
        { paragraph: "¶2", text: "2. Outer two" },
        { paragraph: "¶3", text: "1. Inner one" },
        { paragraph: "¶4", text: "2. Inner two" },
        { paragraph: "¶5", text: "3. Outer three" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "a.", "b.", "3."]);
      expect(generatedTexts(env.editor)).toEqual([]);
      const bothIds = paragraphIdsByText(env.editor);
      expect(bothIds.get("Outer one")).toBe("o1");
      expect(bothIds.get("Inner two")).toBe("i2");

      await env.undoLast();
      expect(env.editor.getJSON().content?.[0]?.type).toBe("bulletList");
      expect(markersOf(env.editor)).toEqual([]);
    } finally {
      await env.close();
    }
  });

  it("honours AI start numbers that do not begin at 1 (from bullets and re-sent whole list)", async () => {
    const env = await setupNote([
      {
        type: "bulletList",
        content: [item("s1", "Phase three"), item("s2", "Phase four"), item("s3", "Phase five")],
      },
    ]);
    try {
      let read = await env.read();
      let res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "3. Phase three" },
        { paragraph: "¶2", text: "4. Phase four" },
        { paragraph: "¶3", text: "5. Phase five" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(markersOf(env.editor)).toEqual(["3.", "4.", "5."]);
      expect(generatedTexts(env.editor)).toEqual([]);
      expect(paragraphIdsByText(env.editor).get("Phase three")).toBe("s1");

      // Re-sending the whole numbered list with new numbers keeps the numbers written
      read = await env.read();
      res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "7. Phase three" },
        { paragraph: "¶2", text: "8. Phase four" },
        { paragraph: "¶3", text: "9. Phase five" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      expect(markersOf(env.editor)).toEqual(["7.", "8.", "9."]);
      expect(generatedTexts(env.editor)).toEqual([]);
    } finally {
      await env.close();
    }
  });

  it("turns a ticked task list into numbers and keeps taskList ticks when a single item is reworded with a dash", async () => {
    const env = await setupNote([
      {
        type: "taskList",
        content: [taskItem("t1", "Send the rota", true), taskItem("t2", "Book the room", false)],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "- Send the rota by Friday" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();
      const list = env.editor.getJSON().content?.[0] as JSONContent | undefined;
      expect(list?.type).toBe("taskList");
      expect((list?.content?.[0] as JSONContent | undefined)?.attrs?.checked).toBe(true);
    } finally {
      await env.close();
    }
  });

  it("handles partial list conversion with edited item words while keeping siblings User-owned and numbered", async () => {
    const env = await setupNote([
      {
        type: "orderedList",
        content: [
          item("e1", "Alpha step"),
          item("e2", "Beta step"),
          item("e3", "Gamma step"),
          item("e4", "Delta step"),
        ],
      },
    ]);
    try {
      const read = await env.read();
      const res = await env.propose(String(read.structuredContent?.version), [
        { paragraph: "¶2", text: "- Beta revised step" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env.client.settled();

      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3."]);
      expect(generatedTexts(env.editor).join("").trim()).toBe("revised");
      const ids = paragraphIdsByText(env.editor);
      expect(ids.get("Alpha step")).toBe("e1");
      expect(ids.get("Beta revised step")).toBe("e2");
      expect(ids.get("Gamma step")).toBe("e3");
      expect(ids.get("Delta step")).toBe("e4");

      await env.undoLast();
      expect(markersOf(env.editor)).toEqual(["1.", "2.", "3.", "4."]);
    } finally {
      await env.close();
    }
  });
});

describe("Manual editor list commands match partial numbering continuation", () => {
  const orderedDoc = (): JSONContent => ({
    type: "doc",
    content: [
      {
        type: "orderedList",
        content: [item("m1", "A"), item("m2", "B"), item("m3", "C"), item("m4", "D")],
      },
    ],
  });

  it("Turn into Bulleted list on item 2 gives 1 A, bullet B, 2 C, 3 D", () => {
    const editor = headlessEditor();
    try {
      editor.commands.setContent(orderedDoc());
      caretIn(editor, "B");
      const toBullets = TURN_INTO.find((entry) => entry.id === "bullet-list");
      expect(toBullets).toBeDefined();
      toBullets?.run(editor);
      expect(editor.getJSON().content?.map((n) => n.type)).toEqual([
        "orderedList",
        "bulletList",
        "orderedList",
      ]);
      expect(markersOf(editor)).toEqual(["1.", "2.", "3."]);
    } finally {
      editor.destroy();
    }
  });

  it("Turn into Text on item 2 also continues numbering on C and D", () => {
    const editor = headlessEditor();
    try {
      editor.commands.setContent(orderedDoc());
      caretIn(editor, "B");
      const toText = TURN_INTO.find((entry) => entry.id === "text");
      expect(toText).toBeDefined();
      toText?.run(editor);
      expect(editor.getJSON().content?.map((n) => n.type)).toEqual([
        "orderedList",
        "paragraph",
        "orderedList",
      ]);
      expect(markersOf(editor)).toEqual(["1.", "2.", "3."]);
    } finally {
      editor.destroy();
    }
  });

  it("continues numbering when turning item 2 of a nested ordered list into a bullet", () => {
    const editor = headlessEditor();
    try {
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "orderedList",
            content: [
              item("out1", "Outer", {
                type: "orderedList",
                content: [item("in1", "Sub A"), item("in2", "Sub B"), item("in3", "Sub C")],
              }),
            ],
          },
        ],
      });
      caretIn(editor, "Sub B");
      const toBullets = TURN_INTO.find((entry) => entry.id === "bullet-list");
      expect(toBullets).toBeDefined();
      toBullets?.run(editor);
      expect(markersOf(editor)).toEqual(["1.", "a.", "b."]);
    } finally {
      editor.destroy();
    }
  });

  it("handles ordered items with nested lists, joins compatible sibling lists, keeps intact outer start, and normalizes mixed-depth selections", () => {
    const toBullets = TURN_INTO.find((entry) => entry.id === "bullet-list");
    const toOrdered = TURN_INTO.find((entry) => entry.id === "ordered-list");

    // 1. Ordered item with nested list under it converts cleanly without reparenting
    const ed1 = headlessEditor();
    try {
      ed1.commands.setContent({
        type: "doc",
        content: [
          {
            type: "orderedList",
            content: [
              item("u1", "Outer one", {
                type: "bulletList",
                content: [item("u1a", "Child one")],
              }),
              item("u2", "Outer two", {
                type: "bulletList",
                content: [item("u2a", "Child two")],
              }),
            ],
          },
        ],
      });
      caretIn(ed1, "Outer two");
      toBullets?.run(ed1);
      expect(ed1.getJSON().content?.map((n) => n.type)).toEqual(["bulletList"]);
      expect(ed1.getJSON().content?.[0]?.content?.length).toBe(2);
    } finally {
      ed1.destroy();
    }

    // 2. Plain paragraph between two ordered lists joins into one 1. 2. 3. list
    const ed2 = headlessEditor();
    try {
      ed2.commands.setContent({
        type: "doc",
        content: [
          { type: "orderedList", content: [item("j1", "Alpha")] },
          { type: "paragraph", attrs: { id: "j2" }, content: [{ type: "text", text: "Bravo" }] },
          { type: "orderedList", content: [item("j3", "Charlie")] },
        ],
      });
      caretIn(ed2, "Bravo");
      toOrdered?.run(ed2);
      expect(ed2.getJSON().content?.map((n) => n.type)).toEqual(["orderedList"]);
      expect(markersOf(ed2)).toEqual(["1.", "2.", "3."]);
    } finally {
      ed2.destroy();
    }

    // 3. Converting a nested item leaves an intact outer ordered list (start: 5) untouched
    const ed3 = headlessEditor();
    try {
      ed3.commands.setContent({
        type: "doc",
        content: [
          { type: "orderedList", content: [item("prev1", "Earlier")] },
          {
            type: "paragraph",
            attrs: { id: "sep" },
            content: [{ type: "text", text: "Separator" }],
          },
          {
            type: "orderedList",
            attrs: { start: 5 },
            content: [
              item("o5", "Five"),
              item("o6", "Six", {
                type: "orderedList",
                content: [item("n1", "Sub one"), item("n2", "Sub two"), item("n3", "Sub three")],
              }),
              item("o7", "Seven"),
            ],
          },
        ],
      });
      caretIn(ed3, "Sub two");
      toBullets?.run(ed3);
      expect(markersOf(ed3)).toEqual(["1.", "5.", "6.", "a.", "b.", "7."]);
    } finally {
      ed3.destroy();
    }

    // 4. Mixed-depth selection across nested bullets and an outer ordered item wraps all cleanly
    const ed4 = headlessEditor();
    try {
      ed4.commands.setContent({
        type: "doc",
        content: [
          {
            type: "orderedList",
            content: [
              item("mx1", "Outer A", {
                type: "bulletList",
                content: [item("mx2", "Nested B"), item("mx3", "Nested C")],
              }),
              item("mx4", "Outer D"),
            ],
          },
        ],
      });
      let from = -1;
      let to = -1;
      ed4.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === "Nested B") from = pos + 1;
        if (node.isTextblock && node.textContent === "Outer D")
          to = pos + 1 + node.textContent.length;
        return true;
      });
      ed4.commands.setTextSelection({ from, to });
      toBullets?.run(ed4);
      const top = ed4.getJSON().content ?? [];
      expect(top.some((n) => n.type === "bulletList")).toBe(true);
      const bulletTexts: string[] = [];
      ed4.state.doc.descendants((node) => {
        if (node.type.name === "bulletList") {
          node.descendants((c) => {
            if (c.isTextblock) bulletTexts.push(c.textContent);
            return true;
          });
          return false;
        }
        return true;
      });
      expect(bulletTexts).toEqual(["Nested B", "Nested C", "Outer D"]);
    } finally {
      ed4.destroy();
    }

    // 5. Nested checklist item holding a child list converts cleanly to bullets and to numbers
    for (const target of ["bullet-list", "ordered-list"] as const) {
      const ed5 = headlessEditor();
      try {
        ed5.commands.setContent({
          type: "doc",
          content: [
            {
              type: "orderedList",
              content: [
                item("tk-out", "Outer ordered", {
                  type: "taskList",
                  content: [
                    {
                      type: "taskItem",
                      attrs: { checked: true },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "tk-lead" },
                          content: [{ type: "text", text: "Checklist lead" }],
                        },
                        {
                          type: "bulletList",
                          content: [item("tk-deep", "Deep child")],
                        },
                      ],
                    },
                  ],
                }),
              ],
            },
          ],
        });
        caretIn(ed5, "Checklist lead");
        const cmd = target === "bullet-list" ? toBullets : toOrdered;
        expect(() => cmd?.run(ed5)).not.toThrow();
        expect(ed5.state.doc.textContent).toContain("Checklist lead");
        expect(ed5.state.doc.textContent).toContain("Deep child");
        const outerItem = ed5.getJSON().content?.[0]?.content?.[0] as JSONContent | undefined;
        const converted = outerItem?.content?.[1] as JSONContent | undefined;
        expect(converted?.type).toBe(target === "bullet-list" ? "bulletList" : "orderedList");
        expect(converted?.content?.[0]?.type).toBe("listItem");
      } finally {
        ed5.destroy();
      }
    }
  });
});

describe("AI list rebuild edge cases", () => {
  it("preserves nested children on removed parent, applies nested edits in unchanged sublists, preserves start/continues on unnumbered edits, splices list additions, and carries moved-item formatting", async () => {
    // 1. Removing Outer while converting sibling preserves nested Inner
    const env1 = await setupNote([
      {
        type: "bulletList",
        content: [
          item("p-out", "Outer", {
            type: "bulletList",
            content: [item("p-in", "Inner")],
          }),
          item("p-sib", "Sibling"),
        ],
      },
    ]);
    try {
      const read = await env1.read();
      const res = await env1.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", remove: true },
        { paragraph: "¶3", text: "1. Sibling" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env1.client.settled();
      expect(env1.editor.state.doc.textContent).toContain("Inner");
      expect(markersOf(env1.editor)).toEqual(["1."]);
    } finally {
      await env1.close();
    }

    // 2. Nested text rewrite inside an unchanged intermediate sublist is applied when outer list converts
    const env2 = await setupNote([
      {
        type: "bulletList",
        content: [
          item("o1", "Outer one", {
            type: "bulletList",
            content: [item("i1", "Inner original"), item("i2", "Inner drop")],
          }),
          item("o2", "Outer two"),
        ],
      },
    ]);
    try {
      const read = await env2.read();
      const res = await env2.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. Outer one" },
        { paragraph: "¶2", text: "- Inner updated" },
        { paragraph: "¶3", remove: true },
        { paragraph: "¶4", text: "2. Outer two" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env2.client.settled();
      expect(env2.editor.state.doc.textContent).toContain("Inner updated");
      expect(env2.editor.state.doc.textContent).not.toContain("Inner drop");
      expect(markersOf(env2.editor)).toEqual(["1.", "2."]);
    } finally {
      await env2.close();
    }

    // 3. Rewriting a start:5 single-item ordered list without a number preserves start:5,
    //    and splitting an ordered list while editing C without a number preserves continues
    const env3 = await setupNote([
      { type: "orderedList", attrs: { start: 5 }, content: [item("st1", "Only item")] },
      {
        type: "orderedList",
        content: [item("c1", "Alpha"), item("c2", "Beta"), item("c3", "Gamma")],
      },
    ]);
    try {
      let read = await env3.read();
      let res = await env3.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "Only item edited" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env3.client.settled();
      expect(markersOf(env3.editor).slice(0, 1)).toEqual(["5."]);

      read = await env3.read();
      res = await env3.propose(String(read.structuredContent?.version), [
        { paragraph: "¶3", text: "- Beta" },
        { paragraph: "¶4", text: "Gamma edited" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env3.client.settled();
      expect(markersOf(env3.editor)).toEqual(["5.", "1.", "2."]);
    } finally {
      await env3.close();
    }

    // 4. Adding a list item to a list being split in the same call lands cleanly in the rebuilt list
    const env4 = await setupNote([
      {
        type: "orderedList",
        content: [item("a1", "Alpha"), item("a2", "Beta"), item("a3", "Gamma")],
      },
    ]);
    try {
      const read = await env4.read();
      const res = await env4.propose(String(read.structuredContent?.version), [
        { paragraph: "¶2", text: "- Beta" },
        { paragraph: "¶3+", text: "4. New item" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env4.client.settled();
      expect(markersOf(env4.editor)).toEqual(["1.", "2.", "3."]);
      expect(env4.editor.state.doc.textContent).toContain("New item");
      expect(env4.editor.state.doc.textContent.match(/Alpha/g)?.length).toBe(1);
    } finally {
      await env4.close();
    }

    // 5. Swapping highlighted Alpha and plain Bravo while converting bullets to numbered keeps Alpha's highlight and User ownership
    const env5 = await setupNote([
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "sw1" },
                content: [
                  { type: "text", text: "Alpha sentence.", marks: [{ type: "highlight" }] },
                ],
              },
            ],
          },
          item("sw2", "Bravo sentence."),
        ],
      },
    ]);
    try {
      const read = await env5.read();
      const res = await env5.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. Bravo sentence." },
        { paragraph: "¶2", text: "2. Alpha sentence." },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env5.client.settled();
      expect(markersOf(env5.editor)).toEqual(["1.", "2."]);
      expect(generatedTexts(env5.editor)).toEqual([]);
      const highlights: string[] = [];
      env5.editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((m) => m.type.name === "highlight")) {
          highlights.push(node.text ?? "");
        }
        return true;
      });
      expect(highlights).toEqual(["Alpha sentence."]);
    } finally {
      await env5.close();
    }

    // 6. Added ordered list starting at 7 keeps its start: 7 when spliced into a rebuilt list
    const env6 = await setupNote([
      { type: "bulletList", content: [item("sp1", "Alpha"), item("sp2", "Beta")] },
    ]);
    try {
      const read = await env6.read();
      const res = await env6.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "1. Alpha" },
        { paragraph: "¶2+", text: "7. New" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env6.client.settled();
      expect(markersOf(env6.editor)).toEqual(["1.", "7."]);
    } finally {
      await env6.close();
    }

    // 7. Rewriting 1. Alpha, 2. Beta as "5. Alpha" and "Beta edited" (no number on Beta) starts at 5
    const env7 = await setupNote([
      { type: "orderedList", content: [item("num1", "Alpha"), item("num2", "Beta")] },
    ]);
    try {
      const read = await env7.read();
      const res = await env7.propose(String(read.structuredContent?.version), [
        { paragraph: "¶1", text: "5. Alpha" },
        { paragraph: "¶2", text: "Beta edited" },
      ]);
      expect(res.structuredContent?.status).toBe("applied");
      await env7.client.settled();
      expect(markersOf(env7.editor)).toEqual(["5.", "6."]);
    } finally {
      await env7.close();
    }
  });
});
