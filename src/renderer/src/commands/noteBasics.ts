import type { Editor } from "@tiptap/core";
import { flushSync } from "react-dom";
import { core } from "../core";
import { requestCite } from "../editor/citeRequest";
import { inNoteText, openDocumentPicker } from "../editor/documentPicker";
import { mindEditor } from "../editor/openEditors";
import { hasChineseText, tidyNote } from "../editor/tidyNote";
import { insertTableOfContents } from "../editor/tocCommands";
import { showWorking } from "../undo";
import type { Command, CommandContext } from "./registry";
import { mindLiveShown, onlyOne } from "./targets";

/** The open editor of the Mind a command names, or the one in front: null when it isn't open. */
function openNote(ctx: CommandContext): Editor | null {
  const mindId = mindLiveShown(ctx);
  const editor = mindId === null ? null : mindEditor(mindId);
  return editor && !editor.isDestroyed && editor.isEditable ? editor : null;
}

/**
 * Resolves once the window has painted the line just set. The fallback keeps a hidden or throttled
 * window moving; it is under the 100 ms the line must show within.
 */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => requestAnimationFrame(finish));
    setTimeout(finish, 80);
  });
}

export const noteBasicsCommands: readonly Command[] = [
  {
    id: "mind.print",
    assistant: false,
    label: "menu.print",
    keywords: ["print.keywords"],
    shortcut: { keys: "CmdOrCtrl+P" },
    group: "main",
    appliesTo: ["mind", "tab"],
    // Printing changes nothing.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && mindLiveShown(ctx) !== null,
    async run(ctx) {
      const mindId = mindLiveShown(ctx);
      if (mindId) await core.printMind(mindId);
    },
  },
  {
    id: "mind.tableOfContents",
    label: "editor.toc.insert",
    keywords: ["editor.toc.keywords"],
    group: "main",
    appliesTo: ["mind", "tab", "block"],
    // The note's own undo (⌘Z) takes it back.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && openNote(ctx) !== null,
    run(ctx) {
      const editor = openNote(ctx);
      if (editor) insertTableOfContents(editor);
    },
  },
  {
    id: "mind.cite",
    label: "editor.cite.command",
    keywords: ["editor.cite.keywords"],
    group: "main",
    appliesTo: ["mind", "tab", "block"],
    // The Citation goes into the Note, and the Note's own undo (⌘Z) takes it back.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && openNote(ctx) !== null,
    enabled(ctx) {
      const editor = openNote(ctx);
      return editor !== null && inNoteText(editor) ? true : { reason: "editor.noteTextOnly" };
    },
    run(ctx) {
      const editor = openNote(ctx);
      if (editor) requestCite(editor);
    },
  },
  {
    id: "mind.linkDocument",
    label: "editor.linkDocument.command",
    keywords: ["editor.linkDocument.keywords"],
    group: "main",
    appliesTo: ["mind", "tab", "block"],
    // The "@" and the chip it puts in are the Note's own to undo.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && openNote(ctx) !== null,
    enabled(ctx) {
      const editor = openNote(ctx);
      return editor !== null && inNoteText(editor) ? true : { reason: "editor.noteTextOnly" };
    },
    run(ctx) {
      const editor = openNote(ctx);
      if (editor) openDocumentPicker(editor, editor.state.selection.from, { forCommand: true });
    },
  },
  {
    id: "mind.tidy",
    label: "editor.tidy.command",
    keywords: ["editor.tidy.keywords"],
    group: "edit",
    appliesTo: ["mind", "tab", "block"],
    // The note's own undo (⌘Z) takes it back, and its line offers Undo.
    reversible: true,
    // Nothing to tidy in a Note with no Chinese text, so it isn't listed there.
    when(ctx) {
      const editor = onlyOne(ctx) ? openNote(ctx) : null;
      return editor !== null && hasChineseText(editor);
    },
    async run(ctx) {
      const editor = openNote(ctx);
      if (!editor) return;
      // The line is committed before the click's task ends, so a busy machine cannot hold it
      // back past the 100 ms the User is owed.
      let done = () => {};
      flushSync(() => {
        done = showWorking((t) => t("editor.tidy.working"));
      });
      await afterPaint();
      try {
        tidyNote(editor);
      } finally {
        done();
      }
    },
  },
];
