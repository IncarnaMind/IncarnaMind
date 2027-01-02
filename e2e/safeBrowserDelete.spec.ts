import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  removeDataFolder,
} from "./app";
import { readContent, reset, seedKeyNote, stateOf } from "./audit/editorKeyHelpers";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

async function setCaretAtParagraph(
  window: Page,
  paragraphId: string,
  side: "start" | "end",
): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.evaluate(
    (dom, { id, edge }) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      const plugin = note.state.plugins.find(
        (item) => (item as unknown as { key: string }).key === "y-undo$",
      );
      const manager = plugin?.getState(note.state) as
        | { undoManager?: { clear(): void; stopCapturing(): void } }
        | undefined;
      manager?.undoManager?.clear();
      manager?.undoManager?.stopCapturing();
      let at = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === id) {
          at = pos + 1 + (edge === "end" ? node.content.size : 0);
          return false;
        }
        return true;
      });
      if (at < 0) throw new Error(`Missing paragraph ${id}`);
      note.commands.setTextSelection(at);
      note.commands.focus();
    },
    { id: paragraphId, edge: side },
  );
  await focusSettled(window, editor);
}

async function setGapBesideBlock(
  window: Page,
  blockId: string,
  side: "before" | "after",
): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.evaluate((dom, id) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    const plugin = note.state.plugins.find(
      (item) => (item as unknown as { key: string }).key === "y-undo$",
    );
    const manager = plugin?.getState(note.state) as
      | { undoManager?: { clear(): void; stopCapturing(): void } }
      | undefined;
    manager?.undoManager?.clear();
    manager?.undoManager?.stopCapturing();
    let at = -1;
    note.state.doc.descendants((node, pos) => {
      if (node.attrs.id === id) {
        at = pos;
        return false;
      }
      return true;
    });
    if (at < 0) throw new Error(`Missing block ${id}`);
    note.commands.setNodeSelection(at);
    note.commands.focus();
  }, blockId);
  await focusSettled(window, editor);
  await window.keyboard.press(side === "before" ? "ArrowLeft" : "ArrowRight");
}

async function editorJson(window: Page): Promise<unknown> {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON());
}

async function waitForCore(window: Page, id: string, doc: unknown): Promise<void> {
  await expect
    .poll(async () => {
      const stored = await readContent(window, id);
      const normalized = await frontMind(window)
        .getByTestId("mind-editor")
        .evaluate((dom, json) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          return note.schema.nodeFromJSON(json).toJSON();
        }, stored);
      return JSON.stringify(normalized);
    })
    .toBe(JSON.stringify(doc));
}

test("F1, F2, and F3: browser delete guard, word-delete before atoms, and GapCursor composition Undo", async () => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const id = await seedKeyNote(window, sources);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("End 最后。");

    const original = await stateOf(window, id);
    const initialDoc = await editorJson(window);
    await waitForCore(window, id, initialDoc);
    const cdp = await window.context().newCDPSession(window);

    // F1 (macOS real Shift+Delete, and all OSes synthetic beforeinput deleteContentForward across Block edge):
    // joining across paragraph edges never destroys citations, footnotes, chips, figures, checks, or proposals.
    for (const [paraId, mustKeep] of [
      ["page-break", '"type":"footnote"'],
      ["footnote", '"type":"citation"'],
      ["check", '"type":"documentChip"'],
      ["formula", '"type":"calculatedFigure"'],
      ["generated", '"type":"claimCheck"'],
      ["chip", '"type":"proposalDelete"'],
    ] as const) {
      await reset(window, id, original, initialDoc);
      await setCaretAtParagraph(window, paraId, "end");
      if (process.platform === "darwin") {
        await window.keyboard.press("Shift+Delete");
      } else {
        await editor.evaluate((dom) => {
          const target = dom.querySelector(".ProseMirror") ?? dom;
          target.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "deleteContentForward",
              bubbles: true,
              cancelable: true,
            }),
          );
        });
      }
      const after = await editorJson(window);
      const afterStr = JSON.stringify(after);
      expect(afterStr, `F1 ${paraId}`).toContain(mustKeep);
      if (paraId === "page-break") expect(afterStr).toContain("Footnote words.");
      if (paraId === "chip") expect(afterStr).toContain('"type":"proposalInsert"');
      await waitForCore(window, id, after);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => editorJson(window)).toEqual(initialDoc);
    }

    // F2 (Windows and Linux Control+Delete before an inline atom): deletes the word (and trailing
    // space on Windows), keeping documentChip, inlineMath, and calculatedFigure intact.
    if (process.platform !== "darwin") {
      const expectedRest = process.platform === "win32" ? " end." : "  end.";
      for (const [paraId, atomType] of [
        ["chip", "documentChip"],
        ["formula", "inlineMath"],
        ["figure", "calculatedFigure"],
      ] as const) {
        await reset(window, id, original, initialDoc);
        await setCaretAtParagraph(window, paraId, "start");
        await window.keyboard.press("Control+Delete");
        const after = await editorJson(window);
        expect(JSON.stringify(after), `F2 ${paraId}`).toContain(`"type":"${atomType}"`);
        const paraText = await editor.evaluate((dom, pid) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          let text = "";
          note.state.doc.descendants((node) => {
            if (node.type.name === "paragraph" && node.attrs.id === pid) {
              text = node.textBetween(0, node.content.size, "", "");
              return false;
            }
            return true;
          });
          return text;
        }, paraId);
        expect(paraText, `F2 text ${paraId}`).toBe(expectedRest);
        await waitForCore(window, id, after);
        await window.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => editorJson(window)).toEqual(initialDoc);
      }

      // On Linux and Windows Shift+Delete stays Cut: empty selection at paragraph end does not join.
      await reset(window, id, original, initialDoc);
      await setCaretAtParagraph(window, "check", "end");
      await window.keyboard.press("Shift+Delete");
      expect(await editorJson(window)).toEqual(initialDoc);
    }

    // F3 & composition Undo (all OSes): one Undo takes back the whole composition with no pinyin
    // left at a gap beside a picture, chart, and divider, at the start of a collapsed rewrite, in
    // plain text, and in a commented word.
    const assertComposeOneUndo = async (label: string, beforeDoc: unknown) => {
      await cdp.send("Input.imeSetComposition", {
        text: "nihao",
        selectionStart: 5,
        selectionEnd: 5,
      });
      await cdp.send("Input.insertText", { text: "你好" });
      await expect
        .poll(() =>
          editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
        )
        .toBe(false);
      const afterCommit = await editorJson(window);
      expect(JSON.stringify(afterCommit), `compose commit ${label}`).toContain("你好");
      expect(JSON.stringify(afterCommit), `compose no pinyin ${label}`).not.toContain("nihao");
      await waitForCore(window, id, afterCommit);

      await window.keyboard.press("ControlOrMeta+z");
      await expect
        .poll(() => editorJson(window), { message: `one Undo ${label}` })
        .toEqual(beforeDoc);
      expect(
        JSON.stringify(await editorJson(window)),
        `no pinyin after Undo ${label}`,
      ).not.toContain("nihao");
      await waitForCore(window, id, beforeDoc);

      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect
        .poll(() => editorJson(window), { message: `Redo ${label}` })
        .toEqual(afterCommit);
      await waitForCore(window, id, afterCommit);
    };

    for (const [blockId, side] of [
      ["picture", "after"],
      ["chart", "after"],
      ["divider", "before"],
    ] as const) {
      await reset(window, id, original, initialDoc);
      await setGapBesideBlock(window, blockId, side);
      await assertComposeOneUndo(`gap ${side} ${blockId}`, initialDoc);
    }

    // Start of a collapsed rewrite (hidden <del> before <ins>).
    await reset(window, id, original, initialDoc);
    await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      const plugin = note.state.plugins.find(
        (item) => (item as unknown as { key: string }).key === "y-undo$",
      );
      const manager = plugin?.getState(note.state) as
        | { undoManager?: { clear(): void; stopCapturing(): void } }
        | undefined;
      manager?.undoManager?.clear();
      manager?.undoManager?.stopCapturing();
      let at = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === "rewrite") {
          node.descendants((child, offset) => {
            if (child.isText && child.text?.startsWith("Replacement")) {
              at = pos + 1 + offset;
              return false;
            }
            return true;
          });
          return false;
        }
        return true;
      });
      if (at < 0) throw new Error("Missing rewrite replacement");
      note.commands.setTextSelection(at);
      note.commands.focus();
    });
    await focusSettled(window, editor);
    await assertComposeOneUndo("collapsed rewrite start", initialDoc);

    // Plain text paragraph.
    await reset(window, id, original, initialDoc);
    await setCaretAtParagraph(window, "start", "start");
    await assertComposeOneUndo("plain text", initialDoc);

    // Inside a commented word.
    await reset(window, id, original, initialDoc);
    await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      const { schema } = note;
      const paragraph = schema.nodes.paragraph;
      const comment = schema.marks.comment;
      if (!paragraph || !comment) throw new Error("Missing schema types");
      let startPos = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === "start") {
          startPos = pos;
          return false;
        }
        return true;
      });
      const para = paragraph.create({ id: "compose-comment" }, [
        schema.text("See "),
        schema.text("note", [comment.create({ id: "c-compose" })]),
        schema.text(" end."),
      ]);
      note.view.dispatch(note.state.tr.insert(startPos, para));
      const plugin = note.state.plugins.find(
        (item) => (item as unknown as { key: string }).key === "y-undo$",
      );
      const manager = plugin?.getState(note.state) as
        | { undoManager?: { clear(): void; stopCapturing(): void } }
        | undefined;
      manager?.undoManager?.clear();
      manager?.undoManager?.stopCapturing();
      let at = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === "compose-comment") {
          at = pos + 1 + "See no".length;
          return false;
        }
        return true;
      });
      note.commands.setTextSelection(at);
      note.commands.focus();
    });
    await focusSettled(window, editor);
    const commentBeforeCompose = await editorJson(window);
    await waitForCore(window, id, commentBeforeCompose);
    await assertComposeOneUndo("commented word", commentBeforeCompose);

    // F4 (all OSes): at the start of a hidden rewritten paragraph/heading (right after hidden <del>),
    // the DOM caret stays visible and typing lands cleanly as User text without changing hidden <del>.
    await reset(window, id, original, initialDoc);
    await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let at = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === "rewrite") {
          node.descendants((child, offset) => {
            if (child.isText && child.text?.startsWith("Replacement")) {
              at = pos + 1 + offset;
              return false;
            }
            return true;
          });
          return false;
        }
        return true;
      });
      if (at < 0) throw new Error("Missing rewrite replacement");
      note.commands.setTextSelection(at);
      note.commands.focus();
    });
    await focusSettled(window, editor);
    await window.keyboard.press("Delete");
    await expect
      .poll(() =>
        editor.evaluate((dom) => {
          const anchor = document.getSelection()?.anchorNode ?? null;
          if (!anchor || !dom.contains(anchor)) return false;
          let el = anchor instanceof HTMLElement ? anchor : anchor.parentElement;
          while (el && el !== dom) {
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") return false;
            el = el.parentElement;
          }
          return true;
        }),
      )
      .toBe(true);
    await window.keyboard.type("X");
    const rewriteAfterType = await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let result: unknown = null;
      note.state.doc.descendants((node) => {
        if (node.type.name === "paragraph" && node.attrs.id === "rewrite") {
          result = node.toJSON();
          return false;
        }
        return true;
      });
      return result;
    });
    const rewriteStr = JSON.stringify(rewriteAfterType);
    expect(rewriteStr).toContain('"text":"Original paragraph stays."');
    expect(rewriteStr).toContain('"text":"X"');
    expect(rewriteStr).toContain('"text":"eplacement paragraph shows."');

    // Marked-text Backspace inside one paragraph stays the browser's (ProseMirror's own path):
    // 1) An AI-written bold word deleted letter by letter with Backspace and retyped stays bold.
    // 2) A commented word deleted in the middle and retyped keeps the comment; deleting the whole
    //    commented word from its end drops the non-inclusive comment mark on retyping (as on main).
    await reset(window, id, original, initialDoc);
    await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      const { schema } = note;
      const paragraph = schema.nodes.paragraph;
      const bold = schema.marks.bold;
      const generated = schema.marks.generated;
      const comment = schema.marks.comment;
      if (!paragraph || !bold || !generated || !comment) throw new Error("Missing schema types");
      let startPos = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === "start") {
          startPos = pos;
          return false;
        }
        return true;
      });
      if (startPos < 0) throw new Error("Missing start paragraph");
      const aiBoldPara = paragraph.create(
        { id: "ai-bold-test" },
        schema.text("tide", [bold.create(), generated.create()]),
      );
      const commentPara = paragraph.create({ id: "comment-test" }, [
        schema.text("See "),
        schema.text("note", [comment.create({ id: "c-mid" })]),
        schema.text(" and "),
        schema.text("memo", [bold.create(), comment.create({ id: "c-end" })]),
      ]);
      const tr = note.state.tr.insert(startPos, [aiBoldPara, commentPara]);
      note.view.dispatch(tr);
    });
    await setCaretAtParagraph(window, "ai-bold-test", "end");
    for (let i = 0; i < 4; i++) await window.keyboard.press("Backspace");
    await window.keyboard.type("wave");
    const aiBoldNode = await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let found: unknown = null;
      note.state.doc.descendants((node) => {
        if (node.type.name === "paragraph" && node.attrs.id === "ai-bold-test") {
          found = node.toJSON();
          return false;
        }
        return true;
      });
      return found;
    });
    expect(JSON.stringify(aiBoldNode)).toContain('"text":"wave"');
    expect(JSON.stringify(aiBoldNode)).toContain('"type":"bold"');
    expect(JSON.stringify(aiBoldNode)).not.toContain('"type":"generated"');

    // Middle of commented word ("no|te" -> Backspace -> type "a" -> "nate" stays commented).
    await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let at = -1;
      note.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.attrs.id === "comment-test") {
          at = pos + 1 + "See no".length;
          return false;
        }
        return true;
      });
      note.commands.setTextSelection(at);
      note.commands.focus();
    });
    await focusSettled(window, editor);
    await window.keyboard.press("Backspace");
    await window.keyboard.type("a");

    // End of bold commented word ("memo|"): delete all 4 letters and retype "plan" -> stays bold,
    // drops the non-inclusive comment mark (matching main).
    await setCaretAtParagraph(window, "comment-test", "end");
    for (let i = 0; i < 4; i++) await window.keyboard.press("Backspace");
    await window.keyboard.type("plan");
    const commentNode = await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let found: unknown = null;
      note.state.doc.descendants((node) => {
        if (node.type.name === "paragraph" && node.attrs.id === "comment-test") {
          found = node.toJSON();
          return false;
        }
        return true;
      });
      return found;
    });
    const commentRuns =
      (
        commentNode as {
          content?: Array<{
            text?: string;
            marks?: Array<{ type: string; attrs?: { id?: string } }>;
          }>;
        }
      )?.content ?? [];
    const midRun = commentRuns.find((r) => r.text === "nate");
    expect(midRun?.marks?.some((m) => m.type === "comment" && m.attrs?.id === "c-mid")).toBe(true);
    const endRun = commentRuns.find((r) => r.text === "plan");
    expect(endRun?.marks?.some((m) => m.type === "bold")).toBe(true);
    expect(endRun?.marks?.some((m) => m.type === "comment")).toBe(false);

    await cdp.detach();
  } finally {
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});
