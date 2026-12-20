import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createTempDataFolder, startCore } from "../helpers/core";
import { boundEditor, headlessEditor, typeText } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import {  note,  readMind, writeMind } from "../helpers/minds";




describe("highlighting", () => {
  test("highlighted text round-trips through the Mind's Yjs document, and a restart", async () => {
    const dataDir = await createTempDataFolder();
    const firstRun = startCore(dataDir);
    const mind = await firstRun.createMind({ title: "Tides" });
    const writer = await connectToMind(firstRun, mind.id);
    writeMind(writer, [note("Spring tides are strongest at new moon.")]);
    const editor = boundEditor(writer);

    // Select "strongest" and highlight it, as Mod-Shift-H and the formatting menu do.
    const from = 1 + "Spring tides are ".length;
    editor
      .chain()
      .setTextSelection({ from, to: from + "strongest".length })
      .toggleHighlight()
      .run();
    expect(editor.isActive("highlight")).toBe(true);
    await writer.settled();

    // Stored the way y-tiptap stores a mark: a formatting attribute named after it.
    const stored = writer.blocks.get(0) as Y.XmlElement;
    expect((stored.get(0) as Y.XmlText).toDelta()).toEqual([
      { insert: "Spring tides are " },
      { insert: "strongest", attributes: { highlight: {} } },
      { insert: " at new moon." },
    ]);
    firstRun.close();

    // After a restart, an editor opening the Mind shows the same highlight.
    const secondRun = startCore(dataDir);
    const reader = await connectToMind(secondRun, mind.id);
    const reopened = boundEditor(reader);
    expect(reopened.getJSON().content?.[0]?.content).toEqual([
      { type: "text", text: "Spring tides are " },
      { type: "text", text: "strongest", marks: [{ type: "highlight" }] },
      { type: "text", text: " at new moon." },
    ]);

    // Taking it off goes back through Yjs too.
    reopened
      .chain()
      .setTextSelection({ from, to: from + "strongest".length })
      .unsetHighlight()
      .run();
    await reader.settled();
    const third = await connectToMind(secondRun, mind.id);
    expect(readMind(third).child(0).toJSON().content).toEqual([
      { type: "text", text: "Spring tides are strongest at new moon." },
    ]);
  });

  test("`==text==` typed in a Note becomes highlighted text", () => {
    const editor = headlessEditor();
    editor.commands.setTextSelection(1);
    typeText(editor, "Tides are ==strongest== now");

    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: "text", text: "Tides are " },
      { type: "text", text: "strongest", marks: [{ type: "highlight" }] },
      { type: "text", text: " now" },
    ]);
  });
});

describe("smart typography", () => {


  test("leaves LaTeX typed between $$ as it is, and picks up again after the formula", () => {
    const editor = headlessEditor();
    editor.commands.setTextSelection(1);
    typeText(editor, "Area $$r^2 -> \\pi r^2$$ grows -> fast");

    const content = editor.getJSON().content?.[0]?.content;
    expect(content).toEqual([
      { type: "text", text: "Area " },
      { type: "inlineMath", attrs: { latex: "r^2 -> \\pi r^2", proposal: null } },
      { type: "text", text: " grows → fast" },
    ]);
  });

  test("leaves code alone", () => {
    const editor = headlessEditor();
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "codeBlock", attrs: { language: null } }],
    });
    editor.commands.setTextSelection(1);
    typeText(editor, 'const s = "tide" -- 1;');

    expect(editor.state.doc.textContent).toBe('const s = "tide" -- 1;');
  });
});
