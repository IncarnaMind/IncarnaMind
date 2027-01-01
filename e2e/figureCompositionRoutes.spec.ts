import { realpath } from "node:fs/promises";
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "./app";
import { readContent, reset, seedKeyNote, stateOf } from "./editorKeyHelpers";

async function selection(window: Page) {
  return frontMind(window).getByTestId("mind-editor").evaluate((dom) => {
    const editor = (dom as unknown as { editor: Editor }).editor;
    const page = document.getSelection();
    const point = (node: Node | null, offset: number) => {
      if (!node) return null;
      let position: number | null = null;
      if (dom.contains(node)) {
        try {
          position = editor.view.posAtDOM(node, offset);
        } catch {
          position = null;
        }
      }
      return { node: node.nodeName, text: node.textContent?.slice(0, 80), offset, position };
    };
    const selected = editor.state.selection;
    return {
      editor: { from: selected.from, to: selected.to, empty: selected.empty, type: selected.constructor.name },
      page: { anchor: point(page?.anchorNode ?? null, page?.anchorOffset ?? 0), focus: point(page?.focusNode ?? null, page?.focusOffset ?? 0) },
      active: document.activeElement?.outerHTML.slice(0, 200) ?? null,
      focused: editor.view.hasFocus(),
    };
  });
}

async function coords(window: Page, at: "before" | "after" | number) {
  return frontMind(window).getByTestId("mind-editor").evaluate((dom, where) => {
    const editor = (dom as unknown as { editor: Editor }).editor;
    let figure = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "calculatedFigure" && node.attrs.id === "figure-one") figure = pos;
    });
    if (figure < 0) throw new Error("Figure missing");
    const pos = typeof where === "number" ? where : figure + (where === "after" ? 1 : 0);
    const box = editor.view.coordsAtPos(pos);
    return { x: box.left, y: (box.top + box.bottom) / 2, pos };
  }, at);
}

async function normalized(window: Page, id: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect.poll(async () => {
    const saved = await readContent(window, id);
    return editor.evaluate((dom, content) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      return note.schema.nodeFromJSON(content).eq(note.state.doc);
    }, saved);
  }, { timeout: 5000 }).toBe(true);
  const saved = await readContent(window, id);
  return editor.evaluate((dom, content) => {
    const editor = (dom as unknown as { editor: Editor }).editor;
    return editor.schema.nodeFromJSON(content).toJSON();
  }, saved);
}

function otherBlocks(document: JSONContent) {
  return (document.content ?? []).filter((block) => block.attrs?.id !== "figure");
}

const allRoutes = ["click", "arrow-left", "arrow-right", "shift-left", "shift-right", "tab", "type-then-click", "drag-then-click"] as const;
type Route = (typeof allRoutes)[number];

async function runRoutes(info: TestInfo, routes: readonly Route[]) {
  test.setTimeout(300_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const results: unknown[] = [];
  const failures: string[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("End 最后。");
    const original = await stateOf(window, id);
    const originalEditor = await editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON());
    const cdp = await window.context().newCDPSession(window);
    for (const route of routes) {
      try {
        await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
        await window.keyboard.press("Escape");
        await reset(window, id, original, originalEditor);
        const figure = editor.getByTestId("calculated-figure");
        await figure.scrollIntoViewIfNeeded();
        let drag: unknown = null;
        if (route === "type-then-click") {
          await editor.getByText("Bullet first.", { exact: true }).click();
          await window.keyboard.press("End");
          await window.keyboard.type("x");
          await figure.click();
        } else if (route === "drag-then-click") {
          await editor.locator('p[data-id="task"]').scrollIntoViewIfNeeded();
          const from = await coords(window, 145);
          const to = await coords(window, 157);
          await window.mouse.move(from.x, from.y);
          await window.mouse.down();
          await window.mouse.move(to.x, to.y, { steps: 10 });
          await window.mouse.up();
          drag = await selection(window);
          await figure.click();
        } else if (route === "click") await figure.click();
        else {
          if (route === "arrow-left" || route === "shift-left") {
            const from = await coords(window, "after");
            await window.mouse.click(from.x, from.y);
          } else {
            await editor.locator('p[data-id="figure"]').click({ position: { x: 5, y: 8 } });
            await window.keyboard.press("Home");
            for (let step = 0; step < "Figure ".length; step++) await window.keyboard.press("ArrowRight");
          }
          if (route === "tab") await window.keyboard.press("Tab");
          else await window.keyboard.press(route === "arrow-left" ? "ArrowLeft" : route === "arrow-right" ? "ArrowRight" : route === "shift-left" ? "Shift+ArrowLeft" : "Shift+ArrowRight");
        }
        const beforeSelection = await selection(window);
        const before = await normalized(window, id);
        await editor.evaluate((dom) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          const plugin = note.state.plugins.find((item) => (item as unknown as { key: string }).key === "y-undo$");
          const state = plugin?.getState(note.state) as { undoManager?: { clear(): void; stopCapturing(): void } } | undefined;
          state?.undoManager?.clear();
          state?.undoManager?.stopCapturing();
          const events: unknown[] = [];
          const handlers: { name: string; handler: EventListener; capture: boolean }[] = [];
          for (const name of ["compositionstart", "compositionupdate", "compositionend", "beforeinput", "input"]) {
            for (const capture of [true, false]) {
              const handler: EventListener = (event) => {
                const page = document.getSelection();
                const position = (node: Node | null, offset: number) => {
                  if (!node || !dom.contains(node)) return null;
                  try { return note.view.posAtDOM(node, offset); } catch { return null; }
                };
                const input = event as InputEvent;
                events.push({ name, capture, data: input.data, inputType: input.inputType,
                  editor: { from: note.state.selection.from, to: note.state.selection.to },
                  page: [position(page?.anchorNode ?? null, page?.anchorOffset ?? 0), position(page?.focusNode ?? null, page?.focusOffset ?? 0)],
                  composing: note.view.composing });
              };
              document.addEventListener(name, handler, capture);
              handlers.push({ name, handler, capture });
            }
          }
          (dom as unknown as { figureTrace: { events: unknown[]; stop(): void } }).figureTrace = {
            events,
            stop: () => handlers.forEach(({ name, handler, capture }) => document.removeEventListener(name, handler, capture)),
          };
        });
        await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
        const candidateSelection = await selection(window);
        await cdp.send("Input.insertText", { text: "潮汐" });
        const after = await normalized(window, id);
        const afterSelection = await selection(window);
        const events = await editor.evaluate((dom) => {
          const trace = (dom as unknown as { figureTrace: { events: unknown[]; stop(): void } }).figureTrace;
          trace.stop();
          return trace.events;
        });
        await window.keyboard.press("ControlOrMeta+z");
        const undone = await normalized(window, id);
        const unchanged = JSON.stringify(otherBlocks(before)) === JSON.stringify(otherBlocks(after));
        const undoRestored = JSON.stringify(before) === JSON.stringify(undone);
        results.push({ route, drag, beforeSelection, candidateSelection, afterSelection, events, unchanged, undoRestored, before, after, undone });
        if (!unchanged) failures.push(`${route}: another Block changed`);
      } catch (error) {
        failures.push(`${route}: ${String(error)}`);
        results.push({ route, error: String(error), selection: await selection(window) });
      }
    }
    original.destroy();
    await cdp.detach();
    await info.attach("figure-routes", { body: JSON.stringify(results), contentType: "application/json" });
    expect(failures).toEqual([]);
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
    await removeDataFolder(sources);
  }
}

test("figure composition through user selection routes", async ({}, info) => runRoutes(info, allRoutes));
test("figure composition after click", async ({}, info) => runRoutes(info, ["click"]));
test("figure composition after drag and click", async ({}, info) => runRoutes(info, ["drag-then-click"]));
