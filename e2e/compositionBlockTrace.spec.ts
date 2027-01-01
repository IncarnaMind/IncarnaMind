import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { openFromAllByKey } from "./all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "./app";
import { readContent, seedKeyNote } from "./editorKeyHelpers";

async function saved(window: Page, id: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect.poll(async () => {
    const content = await readContent(window, id);
    return editor.evaluate((dom, json) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      return note.schema.nodeFromJSON(json).eq(note.state.doc);
    }, content);
  }, { timeout: 5000 }).toBe(true);
  const content = await readContent(window, id);
  return editor.evaluate((dom, json) => (dom as unknown as { editor: Editor }).editor.schema.nodeFromJSON(json).toJSON(), content);
}

for (const kind of ["picture", "chart", "word", "empty"] as const)
  test(`trace composition on ${kind}`, async ({}, info) => {
    test.setTimeout(120_000);
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const sources = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      const id = await seedKeyNote(window, sources);
      await openFromAllByKey(window, `mind:${id}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor).toContainText("Tail two.");
      if (kind === "empty") await editor.locator('p[data-id="empty-probe"]').click();
      else if (kind === "picture") await editor.getByTestId("mind-picture").first().click();
      else if (kind === "word") await editor.getByTestId("word-block").first().click();
      else {
        await editor.getByTestId("mind-picture").first().click();
        await window.keyboard.press("ArrowRight");
        await window.keyboard.press("ArrowRight");
      }
      const before = await saved(window, id);
      const chosen = await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.state.selection.toJSON();
      });
      expect(chosen.type).toBe(kind === "empty" ? "text" : "node");
      await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const plugin = note.state.plugins.find((item) => (item as unknown as { key: string }).key === "y-undo$");
        const history = plugin?.getState(note.state) as { undoManager?: { clear(): void; stopCapturing(): void } } | undefined;
        history?.undoManager?.clear();
        history?.undoManager?.stopCapturing();
        const identity = new WeakMap<Node, number>();
        let next = 1;
        const number = (node: Node | null) => {
          if (!node) return null;
          let value = identity.get(node);
          if (value === undefined) { value = next++; identity.set(node, value); }
          return value;
        };
        const paragraphs = () => [...dom.querySelectorAll("p")].map((p) => ({ dom: number(p), id: p.getAttribute("data-id"), text: p.textContent?.slice(0, 60) }));
        const events: unknown[] = [];
        const view = note.view as unknown as { input: { compositionNode: Text | null; compositionID: number }; domObserver: { flush(): void } };
        const flush = view.domObserver.flush;
        view.domObserver.flush = function () {
          capture("observer:before");
          const result = flush.call(this);
          capture("observer:after");
          return result;
        };
        const capture = (what: string) => {
          const page = document.getSelection();
          const node = page?.focusNode ?? null;
          const parent = node instanceof Element ? node.closest("p") : node?.parentElement?.closest("p");
          const compositionNode = view.input.compositionNode;
          const selection = note.state.selection;
          events.push({ what, selected: selection.toJSON(), parentText: selection.$from.parent.textContent, composing: note.view.composing,
            compositionNode: number(compositionNode), compositionText: compositionNode?.data ?? null,
            compositionNodeInPage: compositionNode ? dom.contains(compositionNode) : false,
            compositionNodeIsFocus: compositionNode !== null && compositionNode === node,
            compositionID: view.input.compositionID, focusNode: number(node), focusText: node?.nodeValue ?? null,
            pageParagraph: number(parent ?? null), paragraphs: paragraphs() });
        };
        const transactions: unknown[] = [];
        const transaction = ({ transaction: tr }: { transaction: Transaction }) => {
          capture("transaction");
          transactions.push({ steps: tr.steps.map((step) => {
            const data = step.toJSON() as { stepType?: string; from?: number; to?: number; slice?: { content?: { type?: string; attrs?: unknown }[] } };
            return { stepType: data.stepType, from: data.from, to: data.to, content: data.slice?.content?.map((item) => ({ type: item.type, attrs: item.attrs })) };
          }), selection: note.state.selection.toJSON(), paragraphs: paragraphs() });
        };
        note.on("transaction", transaction);
        const mutations: unknown[] = [];
        const observer = new MutationObserver((records) => {
          for (const change of records) mutations.push({ type: change.type, target: number(change.target), parent: number(change.target.parentElement?.closest("p") ?? null), attribute: change.attributeName, added: [...change.addedNodes].map(number), removed: [...change.removedNodes].map(number), paragraphs: paragraphs() });
        });
        observer.observe(dom, { childList: true, subtree: true, attributes: true, characterData: true });
        const listeners: { name: string; callback: EventListener }[] = [];
        for (const name of ["compositionstart", "compositionupdate", "compositionend", "beforeinput", "input"]) {
          const callback: EventListener = (event) => capture(`${name}:${(event as InputEvent).data ?? ""}`);
          document.addEventListener(name, callback);
          listeners.push({ name, callback });
          const before: EventListener = (event) => capture(`capture:${name}:${(event as InputEvent).data ?? ""}`);
          document.addEventListener(name, before, true);
          listeners.push({ name: `capture:${name}`, callback: before });
        }
        capture("before");
        (dom as unknown as { blockTrace: { stop(): unknown } }).blockTrace = {
          stop: () => {
            observer.disconnect();
            note.off("transaction", transaction);
            view.domObserver.flush = flush;
            for (const { name, callback } of listeners) {
              if (name.startsWith("capture:")) document.removeEventListener(name.slice(8), callback, true);
              else document.removeEventListener(name, callback);
            }
            return { events, transactions, mutations };
          },
        };
      });
      const cdp = await window.context().newCDPSession(window);
      for (const text of ["c", "ch", "chao", "chaoxi"]) {
        await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await window.waitForTimeout(300);
      }
      await window.waitForTimeout(1000);
      await cdp.send("Input.insertText", { text: "潮汐" });
      await cdp.detach();
      const trace = await editor.evaluate((dom) => (dom as unknown as { blockTrace: { stop(): unknown } }).blockTrace.stop());
      const after = await saved(window, id);
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(300);
      const once = await saved(window, id);
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(300);
      const twice = await saved(window, id);
      await info.attach("block-trace", { body: JSON.stringify({ kind, chosen, trace, before, after, once, twice }), contentType: "application/json" });
    } finally {
      await app.close();
      await removeDataFolder(data);
      await removeDataFolder(home);
      await removeDataFolder(sources);
    }
  });
