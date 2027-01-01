import { appendFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CDPSession, expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  removeDataFolder,
} from "./app";
import { readContent, reset, seedKeyNote, stateOf } from "./editorKeyHelpers";
import { type KeyPlace, placesOf, readingOf } from "./editorKeyRead";
import { type KeyAction, keyProblems } from "./editorKeyRules";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const KEYS: readonly KeyAction[] = [
  "Backspace",
  "Delete",
  "Control+Backspace",
  "Control+Delete",
  "Alt+Backspace",
  "Alt+Delete",
  "Shift+Backspace",
  "Shift+Delete",
  "Enter",
  "Shift+Enter",
  "letter",
  "composition",
];

async function select(window: Page, place: KeyPlace): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.evaluate((dom, target) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    const plugin = note.state.plugins.find(
      (item) => (item as unknown as { key: string }).key === "y-undo$",
    );
    const manager = plugin?.getState(note.state) as
      | { undoManager?: { clear(): void; stopCapturing(): void } }
      | undefined;
    manager?.undoManager?.clear();
    manager?.undoManager?.stopCapturing();
    const targetNode = note.state.doc.nodeAt(target.at);
    if (
      target.mode === "object" &&
      targetNode &&
      ["table", "tableRow", "tableCell", "tableHeader"].includes(targetNode.type.name)
    ) {
      const cells: number[] = [];
      if (["tableCell", "tableHeader"].includes(targetNode.type.name)) cells.push(target.at);
      else
        targetNode.descendants((node, offset) => {
          if (["tableCell", "tableHeader"].includes(node.type.name)) {
            cells.push(target.at + 1 + offset);
            return false;
          }
          return true;
        });
      const first = cells[0];
      const last = cells.at(-1);
      if (first === undefined || last === undefined)
        throw new Error("The table selection has no cells.");
      note.commands.setCellSelection({ anchorCell: first, headCell: last });
    } else if (["object", "before-object", "after-object"].includes(target.mode))
      note.commands.setNodeSelection(target.at);
    else if (target.mode === "text") note.commands.setTextSelection(target.at);
    note.commands.focus();
  }, place);
  if (place.mode === "before-object") await window.keyboard.press("ArrowLeft");
  if (place.mode === "after-object") await window.keyboard.press("ArrowRight");
  if (place.mode === "start") await window.keyboard.press("ControlOrMeta+Home");
  if (place.mode === "end") await window.keyboard.press("ControlOrMeta+End");
}

async function press(window: Page, cdp: CDPSession, key: KeyAction): Promise<void> {
  if (key === "letter") {
    await window.keyboard.type("x");
  } else if (key === "composition") {
    await cdp.send("Input.imeSetComposition", {
      text: "chao",
      selectionStart: 4,
      selectionEnd: 4,
    });
    await cdp.send("Input.insertText", { text: "潮汐" });
  } else {
    await window.keyboard.press(key);
  }
}

async function coreAgrees(window: Page, id: string, document: unknown): Promise<boolean> {
  const stored = await readContent(window, id);
  const normalized = await frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom, json) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      return editor.schema.nodeFromJSON(json).toJSON();
    }, stored);
  return JSON.stringify(normalized) === JSON.stringify(document);
}

async function waitForCore(window: Page, id: string, document: unknown): Promise<void> {
  await expect
    .poll(() => coreAgrees(window, id, document), { timeout: 3000, intervals: [20, 50, 100] })
    .toBe(true);
}

async function recoverNote(
  window: Page,
  id: string,
  keptTabs: readonly string[],
  reopen: boolean,
): Promise<void> {
  await window.evaluate(
    async ({ kept, mindId, reopen }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const layout = await core.getLayout("main");
      for (const group of layout.groups)
        for (const tab of group.tabs) {
          const note = tab.item.kind === "mind" && tab.item.mindId === mindId;
          if ((reopen && note) || (!note && !kept.includes(tab.id)))
            await core.changeLayout("main", { type: "close", tabId: tab.id });
        }
    },
    { kept: keptTabs, mindId: id, reopen },
  );
  if (reopen || !(await frontMind(window).getByTestId("mind-editor").isVisible()))
    await openFromAllByKey(window, `mind:${id}`);
}

const compact = (_key: string, value: unknown) =>
  typeof value === "string" &&
  (value.startsWith("data:image/") || (value.length > 4000 && value.includes("data:image/")))
    ? `[image-bearing value ${value.length}]`
    : value;

function coveredElsewhere(place: KeyPlace, presentation: string, key: KeyAction): boolean {
  if (
    presentation === "shown" &&
    key === "Backspace" &&
    place.names.some((name) => name.includes("@rewrite:proposalDelete:after"))
  )
    return true;
  if (presentation !== "hidden") return false;
  if (
    place.names.some((name) => name === "paragraph:rewrite:start") &&
    ["Backspace", "Alt+Backspace", "Enter", "composition"].includes(key)
  )
    return true;
  if (
    place.names.some((name) => name === "paragraph:rewrite:end") &&
    ["Delete", "Meta+Backspace"].includes(key)
  )
    return true;
  if (place.names.some((name) => name === "paragraph:rewrite-before:end") && key === "Delete")
    return true;
  if (place.names.some((name) => name === "paragraph:rewrite-after:start") && key === "Backspace")
    return true;
  return place.names.some((name) => name === "paragraph:folded-new:start") && key === "Backspace";
}

const PARTS = 16;

async function runKeyTable(part: number): Promise<void> {
  test.setTimeout(600_000);
  const info = test.info();
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const failures: {
    place: string[];
    mode: string;
    key: KeyAction;
    coveredElsewhere: boolean;
    problems: string[];
    before?: unknown;
    after?: unknown;
  }[] = [];
  const output = join(info.outputDir, "keys.jsonl");
  await mkdir(info.outputDir, { recursive: true });
  await writeFile(output, "");
  let cases = 0;
  let expectedCases = 0;
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const id = await seedKeyNote(window, sources);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("End 最后。");
    const keptTabs = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.getLayout("main")).groups.flatMap(({ tabs }) => tabs.map(({ id }) => id));
    });
    const original = await stateOf(window, id);
    const cdp = await window.context().newCDPSession(window);
    const initial = await readingOf(window);
    expect(initial.screenProblems).toEqual([]);
    await waitForCore(window, id, initial.document);
    const editorBefore = initial.document;
    for (const presentation of ["hidden", "shown"] as const) {
      await reset(window, id, original, editorBefore);
      if (presentation === "shown") {
        await editor.getByTestId("change-was").click();
        await editor.getByTestId("change-section-original").click();
      }
      const allPlaces = await placesOf(window);
      const places = allPlaces.filter((_, index) => index % PARTS === part);
      for (const kind of [
        "paragraph",
        "heading",
        "bulletList",
        "orderedList",
        "taskList",
        "table",
        "blockquote",
        "codeBlock",
        "inlineMath",
        "calculatedFigure",
        "picture",
        "chart",
        "horizontalRule",
        "pageBreak",
        "footnote",
        "citation",
        "documentChip",
        "wordBlock",
      ])
        expect(
          allPlaces.some((place) => place.names.some((name) => name.startsWith(`${kind}:`))),
          kind,
        ).toBe(true);
      await appendFile(
        output,
        `${JSON.stringify({ type: "places", mode: presentation, part, total: allPlaces.length, places })}\n`,
      );
      for (const place of places) {
        const keys: KeyAction[] = [...KEYS];
        if (process.platform === "darwin") keys.push("Meta+Backspace", "Meta+Delete", "Control+h");
        if (place.inListOrTable) keys.push("Tab", "Shift+Tab");
        expectedCases += keys.length;
        for (const key of keys) {
          let resetDone = false;
          const record: (typeof failures)[number] = {
            place: place.names,
            mode: presentation,
            key,
            coveredElsewhere: coveredElsewhere(place, presentation, key),
            problems: [],
          };
          try {
            if (
              await editor.evaluate(
                (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
              )
            )
              await cdp.send("Input.imeSetComposition", {
                text: "",
                selectionStart: 0,
                selectionEnd: 0,
              });
            await window.keyboard.press("Escape");
            await reset(window, id, original, editorBefore);
            resetDone = true;
            await select(window, place);
            await focusSettled(window, editor);
            const before = await readingOf(window);
            record.before = before;
            const tableSelection =
              place.mode === "object" &&
              place.names.some((name) => /^(table|tableRow|tableCell|tableHeader):/.test(name));
            const selectionAgrees = tableSelection
              ? await editor.evaluate((dom, target) => {
                  const note = (dom as unknown as { editor: Editor }).editor;
                  const node = note.state.doc.nodeAt(target);
                  if (!node) return false;
                  const expected: number[] = [];
                  if (["tableCell", "tableHeader"].includes(node.type.name)) expected.push(target);
                  else
                    node.descendants((child, offset) => {
                      if (["tableCell", "tableHeader"].includes(child.type.name)) {
                        expected.push(target + 1 + offset);
                        return false;
                      }
                      return true;
                    });
                  const selected: number[] = [];
                  const selection = note.state.selection as typeof note.state.selection & {
                    forEachCell?: (fn: (cell: unknown, pos: number) => void) => void;
                  };
                  selection.forEachCell?.((_cell, pos) => selected.push(pos));
                  return (
                    JSON.stringify(selected.sort((a, b) => a - b)) ===
                    JSON.stringify(expected.sort((a, b) => a - b))
                  );
                }, place.at)
              : before.selection.from === place.at;
            if ((place.mode === "text" || place.mode === "object") && !selectionAgrees)
              throw new Error("The caret or selected object did not reach the requested place.");
            const opensChip =
              key === "Enter" &&
              place.mode === "object" &&
              place.names.some((name) => name.startsWith("documentChip:"));
            const savedBefore = opensChip ? await readContent(window, id) : null;
            await press(window, cdp, key);
            if (opensChip) {
              await expect(window.getByTestId("viewer-title")).toContainText("Tides");
              await expect.poll(() => readContent(window, id)).toEqual(savedBefore);
              await window.getByTestId("mind-tab").click();
              await expect(editor).toBeVisible();
              const returned = await readingOf(window);
              expect(returned.document).toEqual(before.document);
              await waitForCore(window, id, returned.document);
              delete record.before;
              cases += 1;
              await appendFile(output, `${JSON.stringify(record, compact)}\n`);
              continue;
            }
            if (key === "composition")
              await expect
                .poll(
                  () =>
                    editor.evaluate(
                      (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
                    ),
                  { timeout: 1000 },
                )
                .toBe(false);
            if (!(await editor.isVisible())) throw new Error("The key moved away from the Note.");
            const after = await readingOf(window);
            record.after = after;
            await waitForCore(window, id, after.document);
            record.problems.push(...keyProblems(before, after, key));
            await window.keyboard.press("ControlOrMeta+z");
            const undone = await readingOf(window);
            if (JSON.stringify(undone.document) !== JSON.stringify(before.document))
              record.problems.push("Undo differs");
            await waitForCore(window, id, undone.document);
            await window.keyboard.press("ControlOrMeta+Shift+z");
            const redone = await readingOf(window);
            if (JSON.stringify(redone.document) !== JSON.stringify(after.document))
              record.problems.push("Redo differs");
            await waitForCore(window, id, redone.document);
            if (!redone.selection.visible) record.problems.push("caret is not visible in the Note");
            await window.keyboard.type("x");
            const next = await readingOf(window);
            record.problems.push(
              ...keyProblems(redone, next, "letter").map((problem) => `next letter: ${problem}`),
            );
            await waitForCore(window, id, next.document);
            if (record.problems.length === 0) {
              delete record.before;
              delete record.after;
            }
          } catch (error) {
            record.problems.push(
              `case incomplete: ${(error instanceof Error ? error.message : String(error)).slice(0, 1200)}`,
            );
            if (
              key === "composition" &&
              record.before &&
              !record.after &&
              (await editor.isVisible())
            )
              record.after = await readingOf(window);
            const reopen = key === "composition" || !resetDone;
            if (reopen)
              await cdp.send("Input.imeSetComposition", {
                text: "",
                selectionStart: 0,
                selectionEnd: 0,
              });
            await recoverNote(window, id, keptTabs, reopen);
            if (reopen) {
              await reset(window, id, original, editorBefore);
              if (presentation === "shown") {
                await editor.getByTestId("change-was").click();
                await editor.getByTestId("change-section-original").click();
              }
            }
          }
          cases += 1;
          if (record.problems.length) failures.push(record);
          await appendFile(output, `${JSON.stringify(record, compact)}\n`);
        }
      }
    }
    await cdp.detach();
    expect(cases).toBe(expectedCases);
    expect(cases).toBeGreaterThan(0);
    await info.attach("key-results", { path: output, contentType: "application/x-ndjson" });
    console.log(`KEY_CASES ${cases} PROBLEMS ${failures.length}`);
    expect(failures.length, "See the per-case result artifact.").toBe(0);
  } finally {
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
}

for (let part = 0; part < PARTS; part++) {
  test(`keys at Note places round trip part ${part + 1}`, async () => runKeyTable(part));
}
