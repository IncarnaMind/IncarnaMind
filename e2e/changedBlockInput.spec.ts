import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { type CoreBridge, GENERATED_MARK } from "../src/core/api";
import { blockProposal } from "../src/core/proposals/write";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
} from "./app";
import { savedAsShown } from "./noteSaved";
import { makeNote } from "./stress/walkEngine";

for (const kind of ["insert", "delete"] as const)
  for (const block of ["paragraph", "heading", "listItem"] as const)
    test(`typing at a ${kind} ${block} stays after answering the change`, async () => {
      test.setTimeout(360_000);
      const data = await createDataFolder();
      const home = await realpath(await createDataFolder());
      const { app, window } = await launchApp(data, { home });
      try {
        await dismissChatSetup(window);
        await setLanguage(window, kind === "insert" ? "en" : "zh-CN");
        for (const position of ["start", "end"] as const)
          for (const action of ["Enter", "Shift+Enter", "paste"] as const)
            for (const outcome of ["accept", "reject"] as const)
              await test.step(`${position}, ${action}, ${outcome}`, async () => {
                const text = new Y.XmlText();
                text.insert(0, "Old words.", kind === "insert" ? { [GENERATED_MARK]: {} } : {});
                const proposal = blockProposal(
                  { id: "change", request: "request" },
                  kind,
                  kind === "delete" ? "Old words." : "",
                );
                const changed =
                  block === "listItem"
                    ? mindNode("bulletList", { id: "list" }, [
                        mindNode("listItem", { proposal }, [
                          mindNode("paragraph", { id: "line" }, [text]),
                        ]),
                      ])
                    : mindNode(
                        block,
                        { id: "line", proposal, ...(block === "heading" && { level: 2 }) },
                        [text],
                      );
                const id = await makeNote(window, `Change ${position} ${action} ${outcome}`, [
                  mindNode("paragraph", { id: "before" }, ["Before."]),
                  changed,
                  mindNode("paragraph", { id: "after" }, ["After."]),
                ]);
                await openFromAllByKey(window, `mind:${id}`);
                const editor = frontMind(window).getByTestId("mind-editor");
                await editor.getByText("Old words.", { exact: true }).click();
                await window.keyboard.press(
                  process.platform === "darwin"
                    ? position === "start"
                      ? "Meta+ArrowLeft"
                      : "Meta+ArrowRight"
                    : position === "start"
                      ? "Home"
                      : "End",
                );
                const before = await savedAsShown(window, id);
                if (action === "paste") {
                  await app.evaluate(({ clipboard }) => clipboard.writeText("pasted"));
                  await window.keyboard.press("ControlOrMeta+v");
                } else await window.keyboard.press(action);
                const after = await savedAsShown(window, id);
                if (action === "Enter") {
                  const split = await editor.evaluate((dom) => {
                    const note = (dom as unknown as { editor: Editor }).editor;
                    const { doc, selection } = note.state;
                    let empty = -1;
                    doc.descendants((node, pos) => {
                      if (node.isTextblock && node.content.size === 0 && empty < 0) empty = pos + 1;
                    });
                    if (empty < 0) throw new Error("The new empty Block is missing.");
                    const inside = doc.resolve(empty);
                    return {
                      changes: Array.from(
                        { length: inside.depth },
                        (_, i) => inside.node(i + 1).attrs.proposal ?? null,
                      ),
                      caretText: selection.$from.parent.textContent,
                      caretOffset: selection.$from.parentOffset,
                    };
                  });
                  expect(split.changes.every((change) => change === null)).toBe(true);
                  expect(split.caretText).toBe(position === "start" ? "Old words." : "");
                  expect(split.caretOffset).toBe(0);
                  await window.keyboard.press("ControlOrMeta+z");
                  expect(await savedAsShown(window, id)).toEqual(before);
                  await window.keyboard.press("ControlOrMeta+Shift+z");
                  expect(await savedAsShown(window, id)).toEqual(after);
                }
                const caret = await editor.evaluate((dom) => {
                  const note = (dom as unknown as { editor: Editor }).editor;
                  const selection = note.state.selection;
                  const page = document.getSelection();
                  return {
                    text: note.state.doc.textContent,
                    left: note.state.doc.textBetween(0, selection.from, "", ""),
                    editor: selection.from,
                    page:
                      page?.focusNode && dom.contains(page.focusNode)
                        ? note.view.posAtDOM(page.focusNode, page.focusOffset)
                        : null,
                    focused: note.view.hasFocus(),
                  };
                });
                expect(caret.focused).toBe(true);
                expect(caret.page).toBe(caret.editor);
                await window.keyboard.type("x");
                await expect
                  .poll(() =>
                    editor.evaluate(
                      (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.textContent,
                    ),
                  )
                  .toBe(`${caret.left}x${caret.text.slice(caret.left.length)}`);
                await savedAsShown(window, id);
                await runCommandNamed(
                  window,
                  outcome === "accept" ? "proposal.acceptAll" : "proposal.rejectAll",
                  outcome === "accept"
                    ? "command.proposal.acceptAll"
                    : "command.proposal.rejectAll",
                );
                await expect(editor).toContainText("x");
                expect(JSON.stringify(await savedAsShown(window, id))).toContain("x");
                await window.evaluate(async (mindId) => {
                  const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                  const layout = await core.getLayout("main");
                  const tab = layout.groups
                    .flatMap((group) => group.tabs)
                    .find((item) => item.item.kind === "mind" && item.item.mindId === mindId);
                  if (tab) await core.changeLayout("main", { type: "close", tabId: tab.id });
                }, id);
              });
      } finally {
        await app.close();
        await removeDataFolder(data);
        await removeDataFolder(home);
      }
    });
