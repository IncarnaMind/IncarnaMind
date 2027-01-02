import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { PROPOSAL_ATTRIBUTE } from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
} from "./app";
import { readContent, seedKeyNote } from "./audit/editorKeyHelpers";
import { savedCompositionNote } from "./compositionTestHelpers";
import {
  plainParagraph,
  questionAndAnswerBlocks,
  seedNote,
  setProposalRequest,
} from "./editorActions/fixtures";

test("Redo of Enter keeps the caret in the new paragraph beside a hidden original", async ({
  browserName: _browserName,
}, info) => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const trace: unknown[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator('p[data-id="removed"]')).toBeVisible();
    const snapshot = async (step: string) => {
      const state = await editor.evaluate((dom) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        const plugins = editor.state.plugins;
        const undo = plugins.find(
          (plugin) => (plugin as unknown as { key: string }).key === "y-undo$",
        );
        const sync = plugins.find(
          (plugin) => (plugin as unknown as { key: string }).key === "y-sync$",
        );
        const manager = undo?.getState(editor.state)?.undoManager;
        const binding = sync?.getState(editor.state)?.binding;
        if (!manager || !binding) throw new Error("The Note has no collaboration history.");
        const stack = (items: typeof manager.undoStack) =>
          items.map((item: { meta: Map<unknown, unknown> }) => item.meta.get(binding.type));
        const selection = editor.state.selection;
        const blocks = binding.type
          .toArray()
          .map(
            (block: {
              getAttribute(name: string): unknown;
              _item?: { id: unknown; deleted: boolean };
            }) => ({
              id: block.getAttribute("id"),
              item: block._item?.id ?? null,
              deleted: block._item?.deleted ?? null,
            }),
          );
        const events = (dom as unknown as { historyEvents?: unknown[] }).historyEvents ?? [];
        return {
          selection: {
            from: selection.from,
            to: selection.to,
            parent: selection.$head.parent.type.name,
            text: selection.$head.parent.textContent,
          },
          undo: stack(manager.undoStack),
          redo: stack(manager.redoStack),
          blocks,
          events,
        };
      });
      trace.push({ step, ...state });
      return state;
    };
    await editor.evaluate((dom) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      const plugin = editor.state.plugins.find(
        (entry) => (entry as unknown as { key: string }).key === "y-undo$",
      );
      const manager = plugin?.getState(editor.state)?.undoManager;
      const sync = editor.state.plugins.find(
        (entry) => (entry as unknown as { key: string }).key === "y-sync$",
      );
      const binding = sync?.getState(editor.state)?.binding;
      if (!manager || !binding) throw new Error("The Note has no collaboration history.");
      manager.clear();
      const events: unknown[] = [];
      (dom as unknown as { historyEvents: unknown[] }).historyEvents = events;
      manager.on(
        "stack-item-added",
        (event: { type: string; stackItem: { meta: Map<unknown, unknown> } }) => {
          events.push({
            kind: "added",
            type: event.type,
            selection: editor.state.selection.from,
            saved: event.stackItem.meta.get(binding.type),
          });
        },
      );
      editor.on("transaction", ({ transaction }) => {
        events.push({
          kind: "transaction",
          changed: transaction.docChanged,
          selection: transaction.selection.from,
          meta: Object.keys((transaction as unknown as { meta: Record<string, unknown> }).meta),
        });
      });
    });
    await editor.locator('p[data-id="removed"]').click();
    await window.keyboard.press("End");
    await snapshot("before Enter");
    await window.keyboard.press("Enter");
    await window.waitForTimeout(300);
    await snapshot("after Enter");
    await window.keyboard.press("ControlOrMeta+z");
    await window.waitForTimeout(300);
    await snapshot("after Undo");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await window.waitForTimeout(300);
    const redone = await snapshot("after Redo");
    expect(redone.selection).toMatchObject({ parent: "paragraph", text: "" });
    await window.keyboard.type("x");
    await expect
      .poll(async () => {
        const doc = (await readContent(window, id)) as {
          content?: { type: string; attrs?: { id?: string }; content?: { text?: string }[] }[];
        };
        const blocks = doc.content ?? [];
        const removed = blocks.findIndex((block) => block.attrs?.id === "removed");
        return blocks[removed + 1]?.content?.map((node) => node.text ?? "").join("");
      })
      .toBe("x");
  } finally {
    await info.attach("history-selection-trace", {
      body: JSON.stringify(trace),
      contentType: "application/json",
    });
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});

test("history keeps the caret beside the change in paragraphs, lists and tables", async () => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const id = await seedNote(window, "History places", (doc, blocks) => {
      setProposalRequest(doc, "waiting-request");
      const [question, answer] = questionAndAnswerBlocks("A folded answer?", [
        plainParagraph("An answer that stays folded.", "folded-answer"),
      ]);
      blocks.push([
        plainParagraph("Ordinary middle words.", "ordinary-middle"),
        plainParagraph("Ordinary end words.", "ordinary-end"),
        mindNode("bulletList", {}, [
          mindNode("listItem", {}, [plainParagraph("List middle words.", "list-middle")]),
          mindNode("listItem", {}, [plainParagraph("List end words.", "list-end")]),
        ]),
        mindNode("table", {}, [
          mindNode("tableRow", {}, [
            mindNode("tableCell", {}, [plainParagraph("Cell middle words.", "cell-middle")]),
            mindNode("tableCell", {}, [plainParagraph("Cell end words.", "cell-end")]),
          ]),
        ]),
        plainParagraph("Beside the folded answer.", "beside-fold"),
        question,
        answer,
        mindNode(
          "paragraph",
          {
            id: "waiting",
            [PROPOSAL_ATTRIBUTE]: blockProposal(
              { id: "waiting-change", request: "waiting-request" },
              "insert",
              "",
            ),
          },
          ["Waiting words."],
        ),
        plainParagraph("Paste here.", "paste"),
        plainParagraph("Delete this paragraph.", "delete"),
        plainParagraph("Last paragraph.", "last"),
      ]);
    });
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await editor.getByTestId("question-fold").click();
    await expect(editor.locator(".answer-folded")).toHaveCount(1);
    const cases = [
      ["ordinary-middle", "middle", "enter"],
      ["ordinary-end", "end", "enter"],
      ["list-middle", "middle", "enter"],
      ["list-end", "end", "enter"],
      ["cell-middle", "middle", "enter"],
      ["cell-end", "end", "enter"],
      ["beside-fold", "end", "enter"],
      ["waiting", "end", "enter"],
      ["paste", "end", "paste"],
      ["delete", "end", "delete"],
    ] as const;
    for (const [block, position, action] of cases) {
      await editor.evaluate((dom) => {
        const current = (dom as unknown as { editor: Editor }).editor;
        const history = current.state.plugins.find(
          (plugin) => (plugin as unknown as { key: string }).key === "y-undo$",
        );
        history?.getState(current.state)?.undoManager.clear();
      });
      await editor.locator(`[data-id="${block}"]`).click();
      const edge = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
      await window.keyboard.press(edge);
      if (position === "middle")
        for (let n = 0; n < 6; n++) await window.keyboard.press("ArrowLeft");
      await window.keyboard.type("q");
      await window.waitForTimeout(650);
      if (action === "enter") await window.keyboard.press("Enter");
      if (action === "paste") {
        await app.evaluate(({ clipboard }) => clipboard.writeText("Pasted one.\nPasted two."));
        await window.keyboard.press("ControlOrMeta+v");
      }
      if (action === "delete") await window.keyboard.press("ControlOrMeta+Shift+Backspace");
      await window.waitForTimeout(300);
      const after = await editor.evaluate((dom) => {
        const current = (dom as unknown as { editor: Editor }).editor;
        return { doc: current.getJSON(), at: current.state.selection.from };
      });
      for (const key of [
        "ControlOrMeta+z",
        "ControlOrMeta+z",
        "ControlOrMeta+Shift+z",
        "ControlOrMeta+Shift+z",
      ]) {
        await window.keyboard.press(key);
        await window.waitForTimeout(300);
      }
      await expect
        .poll(
          () => editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON()),
          { message: block },
        )
        .toEqual(after.doc);
      await expect
        .poll(
          () =>
            editor.evaluate(
              (dom) => (dom as unknown as { editor: Editor }).editor.state.selection.from,
            ),
          { message: block },
        )
        .toBe(after.at);
      await window.keyboard.type("x");
      const typed = await editor.evaluate((dom) => {
        const current = (dom as unknown as { editor: Editor }).editor;
        return { doc: current.getJSON(), text: current.state.selection.$head.parent.textContent };
      });
      expect(typed.text, block).toContain("x");
      expect(await savedCompositionNote(window, id), block).toEqual(typed.doc);
      await expect(editor.locator(".answer-folded")).toHaveCount(1);
    }
  } finally {
    await app.close();
    for (const folder of [data, home]) await removeDataFolder(folder);
  }
});

test("Undo of an edit inside a folded answer leaves the caret in visible text", async () => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const id = await seedNote(window, "Folded history", (_doc, blocks) => {
      const [question, answer] = questionAndAnswerBlocks("A folded answer?", [
        plainParagraph("Answer text.", "answer-text"),
      ]);
      blocks.push([plainParagraph("Before."), question, answer, plainParagraph("After.", "after")]);
    });
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await editor.locator('[data-id="answer-text"]').click();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await window.keyboard.type("q");
    await window.waitForTimeout(600);
    await editor.getByTestId("question-fold").click();
    await expect(editor.locator(".answer-folded")).toHaveCount(1);
    await editor.locator('[data-id="after"]').click();
    await window.keyboard.press("ControlOrMeta+z");
    await window.waitForTimeout(300);
    const at = await editor.evaluate((dom) => {
      const current = (dom as unknown as { editor: Editor }).editor;
      const $head = current.state.selection.$head;
      return Array.from({ length: $head.depth + 1 }, (_, depth) => $head.node(depth).type.name);
    });
    expect(at).not.toContain("answer");
    await window.keyboard.type("x");
    await expect(editor.locator(".answer-folded")).toHaveCount(1);
    await savedCompositionNote(window, id);
    const answerText = await editor.evaluate((dom) => {
      const current = (dom as unknown as { editor: Editor }).editor;
      let text = "";
      current.state.doc.descendants((node) => {
        if (node.type.name === "answer") text = node.textContent;
      });
      return text;
    });
    expect(answerText).toBe("Answer text.");
  } finally {
    await app.close();
    for (const folder of [data, home]) await removeDataFolder(folder);
  }
});
