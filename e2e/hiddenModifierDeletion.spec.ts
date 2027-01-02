import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { markKeyOf } from "../src/shared/markKeys";
import { NODE_CHARACTER, recordedTarget } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  mindNode,
  pointAndClick,
  removeDataFolder,
} from "./app";
import { reset, stateOf } from "./audit/editorKeyHelpers";
import { savedCompositionNote } from "./compositionTestHelpers";
import {
  blockProposalParagraph,
  plainParagraph,
  rewrittenBlock,
  seedNote,
  setProposalRequest,
} from "./editorActions/fixtures";

type Place =
  | "paragraph"
  | "heading"
  | "list"
  | "cell"
  | "picture"
  | "picture-after"
  | "divider"
  | "removed"
  | "first"
  | "last"
  | "pair"
  | "paragraph-tail"
  | "heading-tail"
  | "list-tail"
  | "neighbour";

const WORDS = {
  en: { old: "Earlier words are kept.", shown: "Replacement words are shown." },
  "zh-CN": { old: "保留原来的文字。", shown: "显示替换后的文字。" },
} as const;
type Words = (typeof WORDS)[keyof typeof WORDS];
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function makeFixture(window: Page, place: Place, words: Words): Promise<string> {
  return seedNote(window, `Boundary ${place}`, (doc, blocks) => {
    const heading = place === "heading" || place === "heading-tail" || place === "pair";
    let changed: Y.XmlElement;
    if (place.endsWith("-tail")) {
      setProposalRequest(doc, "main-request");
      const ref = { id: "main-change", request: "main-request", target: recordedTarget(words.old) };
      changed = new Y.XmlElement(heading ? "heading" : "paragraph");
      changed.setAttribute(BLOCK_ID_ATTRIBUTE, "changed");
      if (heading) changed.setAttribute("level", "2");
      const text = new Y.XmlText();
      text.insert(0, words.shown, {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
      text.insert(words.shown.length, words.old, {
        [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref,
      });
      changed.insert(0, [text]);
    } else {
      changed = rewrittenBlock(doc, words.old, words.shown, {
        id: "changed",
        proposalId: "main-change",
        request: "main-request",
        nodeName: heading ? "heading" : "paragraph",
      });
    }
    const neighbour = (id: string) =>
      rewrittenBlock(doc, "Earlier neighbour.", "Revised neighbour.", {
        id,
        proposalId: `${id}-change`,
        request: `${id}-request`,
      });
    const before =
      place === "neighbour" ? neighbour("before") : plainParagraph("Before the change.", "before");
    const after =
      place === "neighbour" ? neighbour("after") : plainParagraph("After the change.", "after");
    if (place === "list" || place === "list-tail") {
      blocks.push([
        mindNode("bulletList", { id: "list" }, [
          mindNode("listItem", {}, [before]),
          mindNode("listItem", {}, [changed]),
          mindNode("listItem", {}, [after]),
        ]),
      ]);
    } else if (place === "cell") {
      blocks.push([
        mindNode("table", { id: "table" }, [
          mindNode("tableRow", {}, [mindNode("tableCell", {}, [before, changed, after])]),
        ]),
      ]);
    } else {
      const prior: Y.XmlElement[] = place === "first" ? [] : [before];
      if (place === "picture")
        prior.push(mindNode("picture", { id: "picture", src: PICTURE, alt: "A picture" }));
      if (place === "divider") prior.push(mindNode("horizontalRule", { id: "divider" }));
      if (place === "removed")
        prior.push(blockProposalParagraph(doc, "Removed words.", "delete", { id: "removed" }));
      if (place === "pair") {
        setProposalRequest(doc, "pictures");
        const ref = { id: "pictures", request: "pictures" };
        for (const kind of ["delete", "insert"] as const)
          prior.push(
            mindNode("picture", {
              id: kind === "delete" ? "picture-old" : "picture-new",
              src: PICTURE,
              alt: "A picture",
              [PROPOSAL_ATTRIBUTE]: blockProposal(
                ref,
                kind,
                kind === "delete" ? NODE_CHARACTER : "",
              ),
            }),
          );
      }
      if (place === "last") blocks.push([...prior, changed]);
      else if (place === "picture-after")
        blocks.push([
          ...prior,
          changed,
          mindNode("picture", { id: "picture", src: PICTURE, alt: "A picture" }),
          after,
        ]);
      else blocks.push([...prior, changed, after]);
    }
  });
}

async function clickEdge(
  window: Page,
  edge: "start" | "end",
  words: Words,
  trailing: boolean,
): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  const visible = editor.locator('[data-id="changed"] ins.proposal-insert').first();
  await visible.scrollIntoViewIfNeeded();
  const box = await visible.boundingBox();
  if (!box) throw new Error("The replacement is not visible.");
  await window.mouse.click(
    edge === "start" ? box.x + 1 : box.x + box.width - 1,
    box.y + box.height / 2,
  );
  await window.waitForTimeout(300);
  const selection = await editor.evaluate((dom) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    const page = dom.ownerDocument.getSelection();
    return {
      parent: note.state.selection.$head.parent.attrs.id,
      offset: note.state.selection.$head.parentOffset,
      focused: note.view.hasFocus(),
      editor: note.state.selection.from,
      page: page?.anchorNode ? note.view.posAtDOM(page.anchorNode, page.anchorOffset) : null,
    };
  });
  expect(selection).toMatchObject({
    parent: "changed",
    focused: true,
  });
  const edgeOffset = (trailing ? 0 : words.old.length) + (edge === "end" ? words.shown.length : 0);
  expect(
    trailing && edge === "end" ? [edgeOffset, edgeOffset + words.old.length] : [edgeOffset],
  ).toContain(selection.offset);
  expect(selection.page).toBe(selection.editor);
}

async function clickShownOffset(window: Page, offset: number, words: Words): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  const visible = editor.locator('ins.proposal-insert[data-proposal-id="main-change"]').first();
  await visible.scrollIntoViewIfNeeded();
  const point = await visible.evaluate((element, at) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && at >= (text.textContent?.length ?? 0)) {
      at -= text.textContent?.length ?? 0;
      text = walker.nextNode();
    }
    if (!text) throw new Error("The shown words are missing.");
    const range = element.ownerDocument.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    const box = range.getBoundingClientRect();
    return { x: box.left + 0.5, y: box.top + box.height / 2 };
  }, offset);
  await window.mouse.click(point.x, point.y);
  await expect
    .poll(() =>
      editor.evaluate(
        (dom) => (dom as unknown as { editor: Editor }).editor.state.selection.$head.parentOffset,
      ),
    )
    .toBe(words.old.length + offset);
}

function pictureChanges(doc: unknown): unknown[] {
  const found: unknown[] = [];
  type Node = { attrs?: { id?: string; proposal?: unknown }; content?: unknown[] };
  const visit = (node: Node) => {
    if (node.attrs?.id === "picture-old" || node.attrs?.id === "picture-new")
      found.push({ id: node.attrs.id, proposal: node.attrs.proposal });
    for (const child of node.content ?? [])
      if (child && typeof child === "object") visit(child as Node);
  };
  if (doc && typeof doc === "object") visit(doc as Node);
  return found;
}

async function rejectOriginal(window: Page, id: string, words: Words): Promise<unknown> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await pointAndClick(
    window,
    editor.locator('ins.proposal-insert[data-proposal-id="main-change"]:visible').first(),
  );
  const reject = frontMind(window)
    .locator('[data-proposal-id="main-change"]')
    .getByTestId("change-reject");
  await expect(reject).toBeVisible();
  await pointAndClick(window, reject);
  const rejected = await savedCompositionNote(window, id);
  expect(JSON.stringify(rejected)).toContain(words.old);
  expect(JSON.stringify(rejected)).not.toContain(words.shown);
  return rejected;
}

for (const language of ["en", "zh-CN"] as const)
  for (const group of ["word and line", "other macOS keys"] as const)
    test(`modified deletion keeps hidden changes at visible edges (${language}, ${group})`, async () => {
      test.skip(process.platform !== "darwin" && group === "other macOS keys");
      test.setTimeout(600_000);
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const { app, window } = await launchApp(data, { home });
      try {
        await dismissChatSetup(window);
        const { setLanguage } = await import("./app");
        await setLanguage(window, language);
        const words = WORDS[language];
        const places: Place[] = [
          "paragraph",
          "heading",
          "list",
          "cell",
          "picture",
          "picture-after",
          "divider",
          "removed",
          "first",
          "last",
          "pair",
          "paragraph-tail",
          "heading-tail",
          "list-tail",
          "neighbour",
        ];
        const keys =
          process.platform === "darwin"
            ? group === "word and line"
              ? ([
                  ["Alt+Backspace", "start"],
                  ["Alt+Delete", "end"],
                  ["Meta+Delete", "end"],
                  ["Control+k", "end"],
                ] as const)
              : ([
                  ["Control+h", "start"],
                  ["Control+d", "end"],
                  ["Alt+d", "end"],
                  ["Control+Alt+Backspace", "end"],
                ] as const)
            : ([["Control+Delete", "end"]] as const);
        for (const place of places) {
          const id = await makeFixture(window, place, words);
          await openFromAllByKey(window, `mind:${id}`);
          const editor = frontMind(window).getByTestId("mind-editor");
          await editor.evaluate((dom) => {
            const page = dom as unknown as { nativeDeletions: string[] };
            page.nativeDeletions = [];
            dom.addEventListener("input", (event) => {
              const inputType = (event as InputEvent).inputType;
              if (typeof inputType === "string" && inputType.startsWith("delete"))
                page.nativeDeletions.push(inputType);
            });
          });
          const original = await stateOf(window, id);
          const expected = await editor.evaluate((dom) =>
            (dom as unknown as { editor: Editor }).editor.getJSON(),
          );
          for (const [key, edge] of keys) {
            await reset(window, id, original, expected);
            await clickEdge(window, edge, words, place.endsWith("-tail"));
            if (key !== "Control+k")
              await window.keyboard.press(edge === "start" ? "Backspace" : "Delete");
            await window.waitForTimeout(300);
            const plain = await savedCompositionNote(window, id);
            const plainSelection = await editor.evaluate((dom) =>
              (dom as unknown as { editor: Editor }).editor.state.selection.toJSON(),
            );
            await reset(window, id, original, expected);
            await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              const plugin = note.state.plugins.find(
                (p) => (p as unknown as { key: string }).key === "y-undo$",
              );
              plugin?.getState(note.state)?.undoManager.clear();
            });
            await clickEdge(window, edge, words, place.endsWith("-tail"));
            const before = await savedCompositionNote(window, id);
            await editor.evaluate((dom) => {
              (dom as unknown as { nativeDeletions: string[] }).nativeDeletions = [];
            });
            await window.keyboard.press(key);
            await window.waitForTimeout(300);
            const after = await savedCompositionNote(window, id);
            expect(
              await editor.evaluate(
                (dom) => (dom as unknown as { nativeDeletions: string[] }).nativeDeletions,
              ),
              `${place} ${key} native deletion`,
            ).toEqual([]);
            expect(after, `${place} ${key} matches the plain key`).toEqual(plain);
            expect(
              await editor.evaluate((dom) =>
                (dom as unknown as { editor: Editor }).editor.state.selection.toJSON(),
              ),
              `${place} ${key} selection`,
            ).toEqual(plainSelection);
            expect(JSON.stringify(after), `${place} ${key}`).toContain(words.old);
            if (place === "neighbour")
              expect(JSON.stringify(after)).toContain("Earlier neighbour.");
            if (place === "picture" || place === "picture-after")
              expect(JSON.stringify(after)).toContain('"id":"picture"');
            if (place === "pair") {
              expect(JSON.stringify(after)).toContain('"id":"picture-old"');
              expect(JSON.stringify(after)).toContain('"id":"picture-new"');
            }
            const besidePicture =
              ((place === "picture" && edge === "start") ||
                (place === "picture-after" && edge === "end")) &&
              key !== "Control+k";
            if (besidePicture) {
              const selected = await editor.evaluate((dom) => {
                const note = (dom as unknown as { editor: Editor }).editor;
                return {
                  selection: note.state.selection.toJSON(),
                  id: note.state.selection.$from.nodeAfter?.attrs.id,
                };
              });
              expect(selected.selection).toMatchObject({ type: "node" });
              expect(selected.id).toBe("picture");
              await window.keyboard.press(key);
              const removed = await savedCompositionNote(window, id);
              expect(JSON.stringify(removed)).not.toContain('"id":"picture"');
              await window.keyboard.press("ControlOrMeta+z");
              await expect.poll(() => savedCompositionNote(window, id)).toEqual(after);
              await window.keyboard.press("ControlOrMeta+Shift+z");
              await expect.poll(() => savedCompositionNote(window, id)).toEqual(removed);
            } else {
              await window.keyboard.press("ControlOrMeta+z");
              await expect
                .poll(() => savedCompositionNote(window, id), { message: `${place} ${key} Undo` })
                .toEqual(before);
              await window.keyboard.press("ControlOrMeta+Shift+z");
              await expect
                .poll(() => savedCompositionNote(window, id), { message: `${place} ${key} Redo` })
                .toEqual(after);
            }
            const rejected = await rejectOriginal(window, id, words);
            if (place === "pair") {
              expect(pictureChanges(after)).toHaveLength(2);
              expect(pictureChanges(rejected)).toEqual(pictureChanges(after));
            }
          }
          if (place === "pair" && process.platform === "darwin" && group === "word and line") {
            await reset(window, id, original, expected);
            await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              const plugin = note.state.plugins.find(
                (p) => (p as unknown as { key: string }).key === "y-undo$",
              );
              plugin?.getState(note.state)?.undoManager.clear();
            });
            await editor.getByTestId("mind-picture").first().click();
            await expect
              .poll(() =>
                editor.evaluate((dom) => {
                  const selection = (dom as unknown as { editor: Editor }).editor.state.selection;
                  return "node" in selection
                    ? (selection.node as { attrs: { id: string } }).attrs.id
                    : null;
                }),
              )
              .toBe("picture-old");
            await editor.evaluate((dom) =>
              (dom as unknown as { editor: Editor }).editor.view.focus(),
            );
            await window.keyboard.press("ArrowRight");
            const gap = await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              let pictureEnd = -1;
              note.state.doc.descendants((node, pos) => {
                if (node.attrs.id === "picture-old") pictureEnd = pos + node.nodeSize;
              });
              return { at: note.state.selection.from, pictureEnd, focused: note.view.hasFocus() };
            });
            expect(gap.focused).toBe(true);
            expect(gap.at).toBe(gap.pictureEnd);
            const before = await savedCompositionNote(window, id);
            await window.keyboard.press("Alt+Backspace");
            const after = await savedCompositionNote(window, id);
            for (const value of [words.old, '"id":"picture-old"', '"id":"picture-new"'])
              expect(JSON.stringify(after), "picture gap").toContain(value);
            await window.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
            await window.keyboard.press("ControlOrMeta+Shift+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(after);
            const rejected = await rejectOriginal(window, id, words);
            expect(pictureChanges(after)).toHaveLength(2);
            expect(pictureChanges(rejected)).toEqual(pictureChanges(after));
          }
          if (place === "paragraph" && process.platform !== "darwin" && group === "word and line") {
            await reset(window, id, original, expected);
            await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              const plugin = note.state.plugins.find(
                (p) => (p as unknown as { key: string }).key === "y-undo$",
              );
              plugin?.getState(note.state)?.undoManager.clear();
            });
            await editor.locator('[data-id="after"]').click();
            await window.keyboard.press("End");
            const before = await savedCompositionNote(window, id);
            await window.keyboard.press("Control+Backspace");
            const after = await savedCompositionNote(window, id);
            expect(after).not.toEqual(before);
            expect(JSON.stringify(after)).toContain(words.old);
            await window.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
            await window.keyboard.press("ControlOrMeta+Shift+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(after);
            await rejectOriginal(window, id, words);
          }
          if (place === "paragraph" && language === "en" && group === "word and line") {
            await reset(window, id, original, expected);
            await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              const plugin = note.state.plugins.find(
                (p) => (p as unknown as { key: string }).key === "y-undo$",
              );
              plugin?.getState(note.state)?.undoManager.clear();
            });
            const backward = process.platform === "darwin";
            await clickShownOffset(
              window,
              backward ? "Replacement".length : "Replacement ".length,
              words,
            );
            const before = await savedCompositionNote(window, id);
            await window.keyboard.press(backward ? "Alt+Backspace" : "Control+Delete");
            const after = await savedCompositionNote(window, id);
            expect(JSON.stringify(after)).toContain(words.old);
            expect(JSON.stringify(after)).toContain("Before the change.");
            expect(JSON.stringify(after)).toContain("After the change.");
            const shown = await editor
              .locator('ins.proposal-insert[data-proposal-id="main-change"]')
              .innerText();
            expect(shown.replace(/\s+/g, " ").trim()).toBe(
              backward ? "words are shown." : "Replacement are shown.",
            );
            await window.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
            await window.keyboard.press("ControlOrMeta+Shift+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(after);
            await rejectOriginal(window, id, words);
          }
          if (place === "paragraph" && group === "word and line") {
            await reset(window, id, original, expected);
            await editor.evaluate((dom) => {
              const note = (dom as unknown as { editor: Editor }).editor;
              const plugin = note.state.plugins.find(
                (p) => (p as unknown as { key: string }).key === "y-undo$",
              );
              plugin?.getState(note.state)?.undoManager.clear();
            });
            await clickEdge(window, "start", words, false);
            const before = await savedCompositionNote(window, id);
            await window.keyboard.press("ControlOrMeta+Backspace");
            const rejected = await savedCompositionNote(window, id);
            expect(JSON.stringify(rejected)).toContain(words.old);
            expect(JSON.stringify(rejected)).not.toContain(words.shown);
            await window.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
            await window.keyboard.press("ControlOrMeta+Shift+z");
            await expect.poll(() => savedCompositionNote(window, id)).toEqual(rejected);
          }
          original.destroy();
        }
      } finally {
        await app.close();
        for (const folder of [data, home]) await removeDataFolder(folder);
      }
    });

test("ordinary boundary controls on macOS", async () => {
  test.skip(process.platform !== "darwin");
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    for (const language of ["en", "zh-CN"] as const) {
      const { setLanguage } = await import("./app");
      await setLanguage(window, language);
      for (const [place, key] of [
        ["paragraph", "Meta+Delete"],
        ["list", "Control+d"],
      ] as const) {
        const words = WORDS[language];
        const id = await seedNote(window, `Ordinary ${place}`, (_doc, blocks) => {
          const paragraphs = [
            plainParagraph("Before the change.", "before"),
            plainParagraph(words.shown, "changed"),
            plainParagraph("After the change.", "after"),
          ];
          blocks.push(
            place === "list"
              ? [
                  mindNode(
                    "bulletList",
                    { id: "list" },
                    paragraphs.map((paragraph) => mindNode("listItem", {}, [paragraph])),
                  ),
                ]
              : paragraphs,
          );
        });
        await openFromAllByKey(window, `mind:${id}`);
        const editor = frontMind(window).getByTestId("mind-editor");
        const paragraph = editor.locator('[data-id="changed"]');
        await paragraph.scrollIntoViewIfNeeded();
        const box = await paragraph.boundingBox();
        if (!box) throw new Error("The ordinary paragraph is not visible.");
        await window.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
        await expect
          .poll(() =>
            editor.evaluate(
              (dom) =>
                (dom as unknown as { editor: Editor }).editor.state.selection.$head.parentOffset,
            ),
          )
          .toBe(words.shown.length);
        await editor.evaluate((dom) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          const plugin = note.state.plugins.find(
            (p) => (p as unknown as { key: string }).key === "y-undo$",
          );
          plugin?.getState(note.state)?.undoManager.clear();
        });
        const before = await savedCompositionNote(window, id);
        await window.keyboard.press(key);
        const after = (await savedCompositionNote(window, id)) as {
          content?: { type?: string; content?: unknown[] }[];
        };
        for (const text of [words.shown, "Before the change.", "After the change."])
          expect(JSON.stringify(after)).toContain(text);
        if (place === "paragraph") {
          expect(after.content).toHaveLength(2);
          expect(JSON.stringify(after.content?.[1])).toContain(`${words.shown}After the change.`);
        } else {
          const items = after.content?.[0]?.content as { content?: unknown[] }[] | undefined;
          expect(items).toHaveLength(2);
          expect(items?.[1]?.content).toHaveLength(2);
        }
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
      }
    }
  } finally {
    await app.close();
    for (const folder of [data, home]) await removeDataFolder(folder);
  }
});
