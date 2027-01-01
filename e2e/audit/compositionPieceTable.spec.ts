import { appendFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import { openFromAllByKey } from "../all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  removeDataFolder,
  slideToHandle,
} from "../app";
import { savedCompositionNote as saved } from "../compositionTestHelpers";
import { reset, seedKeyNote, stateOf } from "./editorKeyHelpers";

const pieces = [
  "figure",
  "citation",
  "footnote",
  "inline-formula",
  "block-formula",
  "chip",
  "picture",
  "chart",
  "word",
  "contents",
  "divider",
  "cell",
  "list",
  "pending-figure",
  "pending-picture",
] as const;
type Piece = (typeof pieces)[number];

async function selected(window: Page, piece: Piece) {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom, wanted) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      let found: {
        from: number;
        to: number;
        index: number;
        type: string;
        node: JSONContent;
      } | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (found) return false;
        const matched =
          wanted === "figure"
            ? node.attrs.id === "figure-one"
            : wanted === "pending-figure"
              ? node.attrs.id === "figure-pending"
              : wanted === "citation"
                ? node.attrs.id === "citation-first"
                : wanted === "footnote"
                  ? node.attrs.id === "footnote-one"
                  : wanted === "inline-formula"
                    ? node.type.name === "inlineMath"
                    : wanted === "block-formula"
                      ? node.attrs.id === "math-block"
                      : wanted === "chip"
                        ? node.type.name === "documentChip"
                        : wanted === "picture"
                          ? node.attrs.id === "picture"
                          : wanted === "pending-picture"
                            ? node.attrs.id === "picture-new"
                            : wanted === "chart"
                              ? node.attrs.id === "chart"
                              : wanted === "word"
                                ? node.type.name === "wordBlock"
                                : wanted === "contents"
                                  ? node.attrs.id === "contents"
                                  : wanted === "divider"
                                    ? node.attrs.id === "divider"
                                    : wanted === "cell"
                                      ? node.type.name === "tableCell"
                                      : wanted === "list"
                                        ? node.attrs.id === "bullets"
                                        : false;
        if (matched)
          found = {
            from: pos,
            to: pos + node.nodeSize,
            index: editor.state.doc.resolve(pos).index(0),
            type: node.type.name,
            node: node.toJSON(),
          };
        return !matched;
      });
      if (!found) throw new Error(`Missing ${wanted}`);
      const target = found as {
        from: number;
        to: number;
        index: number;
        type: string;
        node: JSONContent;
      };
      const selection = editor.state.selection;
      const json = selection.toJSON() as { type?: string };
      return {
        ...target,
        childIndex: editor.state.doc.resolve(target.from).index(),
        selection: {
          from: selection.from,
          to: selection.to,
          type: json.type,
          empty: selection.empty,
        },
        whole:
          wanted === "cell"
            ? json.type === "cell"
            : !selection.empty && selection.from === target.from && selection.to === target.to,
        focused: editor.view.hasFocus(),
      };
    }, piece);
}

async function clickPiece(window: Page, piece: Piece) {
  const editor = frontMind(window).getByTestId("mind-editor");
  const target =
    piece === "figure"
      ? editor.getByTestId("calculated-figure").first()
      : piece === "pending-figure"
        ? editor.locator('p[data-id="figure-pending-line"]').getByTestId("calculated-figure")
        : piece === "citation"
          ? editor.getByTestId("citation").first()
          : piece === "footnote"
            ? editor.getByTestId("footnote").first()
            : piece === "inline-formula"
              ? editor.locator('[data-type="inline-math"]').first()
              : piece === "block-formula"
                ? editor.locator('[data-type="block-math"]').first()
                : piece === "chip"
                  ? editor.getByTestId("document-chip").first()
                  : piece === "picture"
                    ? editor.getByTestId("mind-picture").first()
                    : piece === "pending-picture"
                      ? editor.getByTestId("mind-picture").last()
                      : piece === "chart"
                        ? editor.getByTestId("chart").first()
                        : piece === "word"
                          ? editor.getByTestId("word-block").first()
                          : piece === "contents"
                            ? editor.getByTestId("table-of-contents").first()
                            : piece === "divider"
                              ? editor.locator("hr").first()
                              : piece === "cell"
                                ? editor.locator("table td").first()
                                : editor.locator('ul[data-id="bullets"]').first();
  await target.scrollIntoViewIfNeeded();
  if (piece === "cell") {
    const next = editor.locator("table td").last();
    const start = await target.boundingBox();
    const end = await next.boundingBox();
    if (!start || !end) throw new Error("The table cells are not visible.");
    await window.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await window.mouse.down();
    await window.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
    await window.mouse.up();
  } else if (piece === "chart") await target.click({ position: { x: 3, y: 3 }, timeout: 5000 });
  else await target.click({ timeout: 5000 });
}

async function selectAfterClick(window: Page, piece: Piece): Promise<string> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await window.keyboard.press("Escape");
  const initial = await selected(window, piece);
  if (initial.whole && initial.focused) return "click-escape";
  if (piece === "citation" || piece === "footnote" || piece === "inline-formula") {
    const id = piece === "citation" ? "cited" : piece === "footnote" ? "footnote" : "formula";
    const prefix =
      piece === "citation" ? "" : piece === "footnote" ? "Footnote before" : "Formula ";
    const line = editor.locator(`p[data-id="${id}"]`);
    await line.click({ position: { x: 25, y: 8 } });
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
    for (let step = 0; step < prefix.length; step++) await window.keyboard.press("ArrowRight");
    await window.keyboard.press("ArrowRight");
    if ((await selected(window, piece)).whole) return "click-escape-arrows";
    await window.keyboard.press("Shift+ArrowLeft");
    if ((await selected(window, piece)).whole) return "click-escape-shift-left";
    await line.click({ position: { x: 25, y: 8 } });
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
    for (let step = 0; step < prefix.length; step++) await window.keyboard.press("ArrowRight");
    await window.keyboard.press("Shift+ArrowRight");
    return "click-escape-shift-right";
  }
  if (piece === "block-formula") {
    await editor.locator('p[data-id="finish"]').click();
    await window.keyboard.press("End");
    await window.keyboard.press("ArrowRight");
    return "click-escape-arrow";
  }
  if (piece === "chart") {
    await editor.getByTestId("mind-picture").first().click();
    for (let step = 0; step < 3; step++) {
      await window.keyboard.press("ArrowRight");
      if ((await selected(window, piece)).whole) break;
    }
    return "click-escape-arrows";
  }
  if (piece === "list") {
    const handle = await slideToHandle(window, editor.locator('ul[data-id="bullets"]'));
    await handle.click();
    await window.keyboard.press("Escape");
    return "click-handle-escape";
  }
  return "click-escape";
}

function textTokens(block: JSONContent): string[] {
  return (block.content ?? []).flatMap((child) =>
    child.type === "text"
      ? [...(child.text ?? "")].map((char) => JSON.stringify({ char, marks: child.marks ?? [] }))
      : [JSON.stringify(child)],
  );
}

function withoutComposed(tokens: string[]): string[] | null {
  const actual = [...tokens];
  const isChar = (item: string | undefined, char: string) =>
    item !== undefined && (JSON.parse(item) as { char?: string }).char === char;
  const at = actual.findIndex(
    (item, index) => isChar(item, "潮") && isChar(actual[index + 1], "汐"),
  );
  if (at < 0) return null;
  actual.splice(at, 2);
  return actual;
}

function paragraphOnlyGainedInput(before: JSONContent, after: JSONContent): boolean {
  if (
    before.type !== "paragraph" ||
    after.type !== "paragraph" ||
    JSON.stringify(before.attrs) !== JSON.stringify(after.attrs)
  )
    return false;
  return JSON.stringify(textTokens(before)) === JSON.stringify(withoutComposed(textTokens(after)));
}

function changedOutside(before: JSONContent, after: JSONContent, index: number): string[] {
  const newBlocks = after.content ?? [];
  return (before.content ?? []).flatMap((block, at) => {
    if (at === index) return [];
    const id = block.attrs?.id;
    const found = newBlocks.find((next) => id && next.attrs?.id === id);
    if (JSON.stringify(found) === JSON.stringify(block)) return [];
    if (found && paragraphOnlyGainedInput(block, found)) return [];
    return [String(id ?? block.type)];
  });
}

function retains(document: JSONContent, target: JSONContent): boolean {
  return (
    JSON.stringify(document) === JSON.stringify(target) ||
    (document.content ?? []).some((child) => retains(child, target))
  );
}

function countMatches(document: JSONContent, target: JSONContent): number {
  if (JSON.stringify(document) === JSON.stringify(target)) return 1;
  return (document.content ?? []).reduce((count, child) => count + countMatches(child, target), 0);
}

function inlineNeighboursKept(
  before: JSONContent,
  after: JSONContent,
  target: JSONContent,
  retained: boolean,
  childIndex: number,
): boolean {
  if (
    before.type !== "paragraph" ||
    !before.content?.some((child) => JSON.stringify(child) === JSON.stringify(target))
  )
    return true;
  if (retained && JSON.stringify(before) === JSON.stringify(after)) return true;
  if (after.type !== before.type || JSON.stringify(after.attrs) !== JSON.stringify(before.attrs))
    return false;
  const expected = textTokens({
    ...before,
    content: retained ? before.content : before.content.filter((_, index) => index !== childIndex),
  });
  return JSON.stringify(withoutComposed(textTokens(after))) === JSON.stringify(expected);
}

test("composition table on selected pieces", async ({ browserName: _browserName }, info) => {
  test.setTimeout(1_800_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const file = join(info.outputDir, "composition-cells.jsonl");
  await mkdir(info.outputDir, { recursive: true });
  await writeFile(file, "");
  const problems: string[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources, true);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("Tail two.");
    const original = await stateOf(window, id);
    const editorBefore = await editor.evaluate((dom) =>
      (dom as unknown as { editor: Editor }).editor.getJSON(),
    );
    const cdp = await window.context().newCDPSession(window);
    await clickPiece(window, "picture");
    const beforeToggle = await saved(window, id);
    const selectionBeforeToggle = await selected(window, "picture");
    expect(selectionBeforeToggle.selection.type).toBe("node");
    await cdp.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Process",
      code: "Lang1",
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    });
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Process",
      code: "Lang1",
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    });
    expect(await saved(window, id)).toEqual(beforeToggle);
    expect((await selected(window, "picture")).selection).toEqual(selectionBeforeToggle.selection);
    for (const piece of pieces)
      for (const input of ["keyboard", "direct"] as const)
        for (let attempt = 1; attempt <= 5; attempt++) {
          try {
            await cdp.send("Input.imeSetComposition", {
              text: "",
              selectionStart: 0,
              selectionEnd: 0,
            });
            await window.keyboard.press("Escape");
            await reset(window, id, original, editorBefore);
            await clickPiece(window, piece);
            let chosen = await selected(window, piece);
            let route = "click";
            if (!chosen.whole || !chosen.focused) {
              route = await selectAfterClick(window, piece);
              chosen = await selected(window, piece);
            }
            if (!chosen.whole || !chosen.focused) {
              if (
                piece !== "list" &&
                !(
                  process.platform === "darwin" &&
                  ["citation", "footnote", "inline-formula"].includes(piece)
                )
              )
                problems.push(`${piece} ${input} ${attempt}: the piece could not be selected`);
              await appendFile(
                file,
                `${JSON.stringify({ piece, input, attempt, route, chosen, result: "not-selected" })}\n`,
              );
              continue;
            }
            const before = await saved(window, id);
            await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              const plugin = note.state.plugins.find(
                (item) => (item as unknown as { key: string }).key === "y-undo$",
              );
              const state = plugin?.getState(note.state) as
                | { undoManager?: { clear(): void; stopCapturing(): void } }
                | undefined;
              state?.undoManager?.clear();
              state?.undoManager?.stopCapturing();
            });
            if (input === "keyboard")
              await cdp.send("Input.dispatchKeyEvent", {
                type: "rawKeyDown",
                key: "Process",
                code: "KeyC",
                windowsVirtualKeyCode: 229,
                nativeVirtualKeyCode: 229,
              });
            for (const text of ["c", "ch", "chao", "chaoxi"]) {
              await cdp.send("Input.imeSetComposition", {
                text,
                selectionStart: text.length,
                selectionEnd: text.length,
              });
              if (text !== "chaoxi") await window.waitForTimeout(300);
            }
            await window.waitForTimeout(1000);
            await cdp.send("Input.insertText", { text: "潮汐" });
            if (input === "keyboard")
              await cdp.send("Input.dispatchKeyEvent", {
                type: "keyUp",
                key: "Process",
                code: "KeyC",
                windowsVirtualKeyCode: 229,
                nativeVirtualKeyCode: 229,
              });
            const after = await saved(window, id);
            const encoded = JSON.stringify(after);
            const changed = changedOutside(before, after, chosen.index);
            const oldBlock = before.content?.[chosen.index];
            const newBlock = after.content?.find(
              (block) => block.attrs?.id && block.attrs.id === oldBlock?.attrs?.id,
            );
            const selectedInline =
              oldBlock?.type === "paragraph" &&
              oldBlock.content?.some(
                (child) => JSON.stringify(child) === JSON.stringify(chosen.node),
              );
            const retained =
              selectedInline && oldBlock
                ? !!newBlock &&
                  countMatches(newBlock, chosen.node) >= countMatches(oldBlock, chosen.node)
                : retains(after, chosen.node);
            const inlineKept =
              !selectedInline ||
              (!!oldBlock &&
                !!newBlock &&
                inlineNeighboursKept(oldBlock, newBlock, chosen.node, retained, chosen.childIndex));
            const previousIds = new Set((before.content ?? []).map((block) => block.attrs?.id));
            const added = (after.content ?? []).filter(
              (block) => block.attrs?.id && !previousIds.has(block.attrs.id),
            );
            const newBlocksOkay =
              added.length <= 1 &&
              added.every(
                (block) =>
                  block.type === "paragraph" &&
                  (block.content ?? []).every((child) => child.type === "text") &&
                  /^潮汐$/.test((block.content ?? []).map((child) => child.text ?? "").join("")),
              );
            const composing = await editor.evaluate(
              (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
            );
            const rightPlace = JSON.stringify(after.content?.[chosen.index] ?? null).includes(
              "潮汐",
            );
            const words =
              encoded.split("潮汐").length === 2 &&
              !/(?:chaoxi|chaox|chao|cha|ch|c)潮汐|潮汐(?:chaoxi|chaox|chao|cha|ch|c)/.test(
                encoded,
              ) &&
              !composing;
            await window.keyboard.press("ControlOrMeta+z");
            await window.waitForTimeout(250);
            const undone = await saved(window, id);
            const undo = JSON.stringify(undone) === JSON.stringify(before);
            await window.keyboard.press("ControlOrMeta+z");
            if (!undo) await window.waitForTimeout(250);
            const undoneTwice = await saved(window, id);
            const undo2 = JSON.stringify(undoneTwice) === JSON.stringify(before);
            const afterSecond = changedOutside(before, undoneTwice, -1);
            if (changed.length || !inlineKept || !newBlocksOkay || !undo)
              problems.push(`${piece} ${input} ${attempt}: other content or Undo changed`);
            if (
              encoded.split("潮汐").length !== 2 ||
              composing ||
              /(?:chaoxi|chaox|chao|cha|ch)潮汐/.test(encoded)
            )
              problems.push(`${piece} ${input} ${attempt}: composed text did not finish`);
            if (chosen.selection.type !== "cell" && (!words || !undo))
              problems.push(`${piece} ${input} ${attempt}: input or Undo did not match`);
            if (chosen.selection.type !== "cell") {
              const mustKeep =
                piece.startsWith("pending-") || (input === "direct" && !selectedInline);
              if (retained !== mustKeep)
                problems.push(`${piece} ${input} ${attempt}: the selected piece did not match`);
            }
            const record = {
              piece,
              input,
              attempt,
              route,
              chosen,
              changed,
              inlineKept,
              newBlocksOkay,
              words,
              rightPlace,
              retained,
              composing,
              undo,
              undo2,
              afterSecond,
              ...(changed.length || !inlineKept || !newBlocksOkay || !words || !undo || !undo2
                ? { before, after, undone, undoneTwice }
                : {}),
            };
            await appendFile(file, `${JSON.stringify(record)}\n`);
          } catch (error) {
            problems.push(`${piece} ${input} ${attempt}: ${String(error)}`);
            await appendFile(
              file,
              `${JSON.stringify({ piece, input, attempt, error: String(error) })}\n`,
            );
          }
        }
    await cdp.detach();
    original.destroy();
    await info.attach("composition-cells", { path: file, contentType: "application/x-ndjson" });
    const summary = (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const {
          before: _before,
          after: _after,
          undone: _undone,
          undoneTwice: _undoneTwice,
          ...row
        } = JSON.parse(line) as Record<string, unknown>;
        if (row.chosen && typeof row.chosen === "object") {
          const { node: _node, ...chosen } = row.chosen as Record<string, unknown>;
          row.chosen = chosen;
        }
        return row;
      });
    await info.attach("composition-summary", {
      body: JSON.stringify(summary),
      contentType: "application/json",
    });
    expect(problems).toEqual([]);
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
    await removeDataFolder(sources);
  }
});
