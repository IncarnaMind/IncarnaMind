import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE } from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { makeNote, PICTURE } from "./stress/walkEngine";

const chart = () =>
  mindNode("chart", {
    id: "chart",
    kind: "bar",
    title: "Tides",
    data: { labelHeading: "Month", series: ["2026"], rows: [] },
    source: { kind: "figures" },
  });

async function wordNote(
  window: Page,
  path: string,
  before: boolean,
  text: string,
): Promise<string> {
  const opened = await window.evaluate(async (file) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const imported = await core.importWordFile({ path: file, origin: "own" });
    if (!imported.ok) throw new Error(`Word import refused: ${imported.refusal}`);
    const note = await core.openMind(imported.mind.id);
    await core.closeMind(imported.mind.id);
    return { id: imported.mind.id, state: Array.from(note.state) };
  }, path);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(opened.state));
  const version = Y.encodeStateVector(doc);
  const content = doc.getXmlFragment(MIND_CONTENT_FIELD);
  content.insert(before ? 0 : content.length, [
    mindNode("paragraph", { id: "line" }, text ? [text] : []),
  ]);
  const update = Array.from(Y.encodeStateAsUpdate(doc, version));
  doc.destroy();
  await window.evaluate(
    async ({ id, update }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.applyMindUpdate(id, new Uint8Array(update));
    },
    { id: opened.id, update },
  );
  return opened.id;
}

test("picture change shortcuts match the buttons for either selected picture", async () => {
  test.setTimeout(120_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const proposal = (kind: "insert" | "delete") =>
      blockProposal({ id: "change", request: "request" }, kind, "");
    const picture = (id: string, kind: "insert" | "delete") =>
      mindNode("picture", {
        id,
        src: PICTURE,
        alt: id,
        width: 240,
        height: 120,
        [PROPOSAL_ATTRIBUTE]: proposal(kind),
      });
    const id = await makeNote(window, "Picture change", [
      mindNode("paragraph", { id: "before" }, ["Before."]),
      picture("old-picture", "delete"),
      picture("new-picture", "insert"),
      mindNode("paragraph", { id: "after" }, ["After."]),
    ]);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    const read = () =>
      editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON());
    const before = await read();
    const select = async (index: number) => {
      await editor.getByTestId("mind-picture").nth(index).click();
      await expect
        .poll(() =>
          editor.evaluate((dom) => {
            const selection = (dom as unknown as { editor: Editor }).editor.state.selection;
            return "node" in selection
              ? (selection.node as { attrs: { id: string } }).attrs.id
              : null;
          }),
        )
        .toBe(index === 0 ? "old-picture" : "new-picture");
    };
    const undo = async () => {
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(read).toEqual(before);
    };
    for (const outcome of ["reject", "accept"] as const) {
      await select(0);
      await window.getByTestId(`change-${outcome}`).first().click();
      await expect(editor.getByTestId("mind-picture")).toHaveCount(1);
      const buttonResult = await read();
      await undo();
      for (const index of [0, 1]) {
        await select(index);
        await window.keyboard.press(
          outcome === "reject" ? "ControlOrMeta+Backspace" : "ControlOrMeta+Enter",
        );
        await expect.poll(read).toEqual(buttonResult);
        await undo();
      }
    }
  } finally {
    await app.close();
    for (const folder of [data, home]) await removeDataFolder(folder);
  }
});

test("a key selects the Block next to a paragraph before removing it", async () => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const word = join(sources, "Kept.docx");
  await writeFile(
    word,
    wordFile({
      body: `<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${paragraph("Kept Word paragraph.")}</w:sdtContent></w:sdt>`,
    }),
  );
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    for (const kind of ["picture", "chart", "wordBlock", "tableOfContents"] as const) {
      if (kind === "wordBlock") {
        await setLanguage(window, "zh-CN");
        await setWindowSize(app, window, 900, 700);
      }
      for (const side of ["before", "after"] as const) {
        for (const text of ["", "Ordinary paragraph."]) {
          for (const modifier of [
            "",
            process.platform === "darwin" ? "Alt+" : "Control+",
            ...(process.platform === "darwin" && side === "before" ? ["ControlH"] : []),
          ]) {
            const line = () => mindNode("paragraph", { id: "line" }, text ? [text] : []);
            let id: string;
            if (kind === "wordBlock") {
              id = await wordNote(window, word, side === "after", text);
            } else {
              const object =
                kind === "picture"
                  ? mindNode("picture", {
                      id: "picture",
                      src: PICTURE,
                      alt: "Picture caption",
                      width: 240,
                      height: 120,
                    })
                  : kind === "chart"
                    ? chart()
                    : mindNode("tableOfContents", { id: "contents" });
              id = await makeNote(
                window,
                `Block ${kind} ${side} ${text} ${modifier}`,
                side === "before" ? [object, line()] : [line(), object],
              );
            }
            await openFromAllByKey(window, `mind:${id}`);
            const editor = frontMind(window).getByTestId("mind-editor");
            const target = editor.getByTestId(
              kind === "wordBlock"
                ? "word-block"
                : kind === "picture"
                  ? "mind-picture"
                  : kind === "chart"
                    ? "chart"
                    : "table-of-contents",
            );
            await expect(target).toBeVisible();
            const intended = await editor.evaluate((dom, direction) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              let at = -1;
              note.state.doc.descendants((node, pos) => {
                if (node.isTextblock && node.attrs.id === "line")
                  at = pos + 1 + (direction === "after" ? node.content.size : 0);
              });
              if (at < 0) throw new Error("The paragraph is missing.");
              note.commands.focus(at);
              return at;
            }, side);
            await focusSettled(window, editor);
            await expect
              .poll(() =>
                editor.evaluate(
                  (dom) => (dom as unknown as { editor: Editor }).editor.state.selection.from,
                ),
              )
              .toBe(intended);
            const before = await editor.evaluate((dom) =>
              (dom as unknown as { editor: Editor }).editor.getJSON(),
            );
            if (kind === "picture" && side === "before" && text && !modifier) {
              await window.keyboard.press("ControlOrMeta+Shift+Backspace");
              await expect(editor).not.toContainText(text);
              await expect(target).toBeVisible();
              await window.keyboard.press("ControlOrMeta+z");
              await expect
                .poll(() =>
                  editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON()),
                )
                .toEqual(before);
              await editor.evaluate((dom) => {
                const note = (dom as unknown as { editor: Editor }).editor;
                let at = -1;
                note.state.doc.descendants((node, pos) => {
                  if (node.isTextblock && node.attrs.id === "line") at = pos + 1;
                });
                if (at < 0) throw new Error("The paragraph is missing after Undo.");
                note.commands.focus(at);
              });
              await focusSettled(window, editor);
            }
            const key =
              modifier === "ControlH"
                ? "Control+h"
                : `${modifier}${side === "before" ? "Backspace" : "Delete"}`;
            await window.keyboard.press(key);
            await expect
              .poll(() =>
                editor.evaluate((dom) => {
                  const note = (dom as unknown as { editor: Editor }).editor;
                  const selected = note.state.selection as typeof note.state.selection & {
                    node?: { type: { name: string } };
                  };
                  return selected.node?.type.name ?? null;
                }),
              )
              .toBe(kind);
            const outline =
              kind === "picture"
                ? target.getByTestId("mind-picture-image")
                : kind === "chart"
                  ? target.getByTestId("chart-body")
                  : target;
            await expect
              .poll(() => outline.evaluate((el) => getComputedStyle(el).outlineStyle))
              .toBe("solid");
            if (kind === "tableOfContents" && side === "before" && text && !modifier)
              await test.info().attach("selected-block", {
                body: await window.screenshot(),
                contentType: "image/png",
              });
            expect(
              await editor.evaluate((dom) =>
                (dom as unknown as { editor: Editor }).editor.getJSON(),
              ),
            ).toEqual(before);
            await window.keyboard.press(key);
            await expect(target).toHaveCount(0);
            await window.keyboard.press("ControlOrMeta+z");
            await expect(target).toBeVisible();
            await expect
              .poll(() =>
                editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON()),
              )
              .toEqual(before);
          }
        }
      }
    }
  } finally {
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});
