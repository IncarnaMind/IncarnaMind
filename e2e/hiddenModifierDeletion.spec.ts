import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE } from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { NODE_CHARACTER } from "../src/shared/proposals";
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
  | "divider"
  | "removed"
  | "first"
  | "pair";

const OLD = "Earlier words are kept.";
const NEW = "Replacement words are shown.";
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function makeFixture(window: Page, place: Place): Promise<string> {
  return seedNote(window, `Boundary ${place}`, (doc, blocks) => {
    const changed = rewrittenBlock(doc, OLD, NEW, {
      id: "changed",
      proposalId: "main-change",
      request: "main-request",
      nodeName: place === "heading" || place === "pair" ? "heading" : "paragraph",
    });
    const before = plainParagraph("Before the change.", "before");
    const after = plainParagraph("After the change.", "after");
    if (place === "list") {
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
      blocks.push([...prior, changed, after]);
    }
  });
}

async function clickEdge(window: Page, edge: "start" | "end"): Promise<void> {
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
    offset: OLD.length + (edge === "end" ? NEW.length : 0),
    focused: true,
  });
  expect(selection.page).toBe(selection.editor);
}

async function rejectOriginal(window: Page, id: string): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await pointAndClick(window, editor.locator("ins.proposal-insert:visible").first());
  const reject = frontMind(window)
    .locator('[data-proposal-id="main-change"]')
    .getByTestId("change-reject");
  await expect(reject).toBeVisible();
  await pointAndClick(window, reject);
  const rejected = await savedCompositionNote(window, id);
  expect(JSON.stringify(rejected)).toContain(OLD);
  expect(JSON.stringify(rejected)).not.toContain(NEW);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`modified deletion keeps hidden changes at visible edges (${language})`, async () => {
    test.setTimeout(600_000);
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      const { setLanguage } = await import("./app");
      await setLanguage(window, language);
      const places: Place[] = [
        "paragraph",
        "heading",
        "list",
        "cell",
        "picture",
        "divider",
        "removed",
        "first",
        "pair",
      ];
      const keys =
        process.platform === "darwin"
          ? ([
              ["Alt+Backspace", "start"],
              ["Alt+Delete", "end"],
              ["Meta+Delete", "end"],
              ["Control+k", "end"],
            ] as const)
          : ([["Control+Delete", "end"]] as const);
      for (const place of places) {
        const id = await makeFixture(window, place);
        await openFromAllByKey(window, `mind:${id}`);
        const editor = frontMind(window).getByTestId("mind-editor");
        const original = await stateOf(window, id);
        const expected = await editor.evaluate((dom) =>
          (dom as unknown as { editor: Editor }).editor.getJSON(),
        );
        for (const [key, edge] of keys) {
          await reset(window, id, original, expected);
          await clickEdge(window, edge);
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
          await clickEdge(window, edge);
          const before = await savedCompositionNote(window, id);
          await window.keyboard.press(key);
          await window.waitForTimeout(300);
          const after = await savedCompositionNote(window, id);
          expect(after, `${place} ${key} matches the plain key`).toEqual(plain);
          expect(
            await editor.evaluate((dom) =>
              (dom as unknown as { editor: Editor }).editor.state.selection.toJSON(),
            ),
            `${place} ${key} selection`,
          ).toEqual(plainSelection);
          expect(JSON.stringify(after), `${place} ${key}`).toContain(OLD);
          if (place === "picture") expect(JSON.stringify(after)).toContain('"id":"picture"');
          if (place === "pair") {
            expect(JSON.stringify(after)).toContain('"id":"picture-old"');
            expect(JSON.stringify(after)).toContain('"id":"picture-new"');
          }
          await window.keyboard.press("ControlOrMeta+z");
          await expect
            .poll(() => savedCompositionNote(window, id), { message: `${place} ${key} Undo` })
            .toEqual(before);
          await window.keyboard.press("ControlOrMeta+Shift+z");
          await expect
            .poll(() => savedCompositionNote(window, id), { message: `${place} ${key} Redo` })
            .toEqual(after);
          await rejectOriginal(window, id);
        }
        if (place === "pair" && process.platform === "darwin") {
          await reset(window, id, original, expected);
          await editor.evaluate((dom) => {
            const note = (dom as unknown as { editor: Editor }).editor;
            const plugin = note.state.plugins.find(
              (p) => (p as unknown as { key: string }).key === "y-undo$",
            );
            plugin?.getState(note.state)?.undoManager.clear();
          });
          await editor.locator('[data-id="picture-new"]').click();
          await window.keyboard.press("ArrowRight");
          const before = await savedCompositionNote(window, id);
          await window.keyboard.press("Alt+Backspace");
          const after = await savedCompositionNote(window, id);
          for (const value of [OLD, '"id":"picture-old"', '"id":"picture-new"'])
            expect(JSON.stringify(after), "picture gap").toContain(value);
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
          await window.keyboard.press("ControlOrMeta+Shift+z");
          await expect.poll(() => savedCompositionNote(window, id)).toEqual(after);
          await rejectOriginal(window, id);
        }
        if (place === "paragraph" && process.platform !== "darwin") {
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
          expect(JSON.stringify(after)).toContain(OLD);
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedCompositionNote(window, id)).toEqual(before);
          await window.keyboard.press("ControlOrMeta+Shift+z");
          await expect.poll(() => savedCompositionNote(window, id)).toEqual(after);
          await rejectOriginal(window, id);
        }
        original.destroy();
      }
    } finally {
      await app.close();
      for (const folder of [data, home]) await removeDataFolder(folder);
    }
  });
}
