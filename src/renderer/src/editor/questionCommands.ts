import { Extension } from "@tiptap/core";
import { cursorBelowQuestion } from "./notePlace";

/**
 * A Question line from an earlier version can be edited like any text: Enter
 * leaves it for a new line under its Answer (Shift+Enter breaks the line).
 */
export const QuestionCommands = Extension.create({
  name: "questionCommands",
  // Before Enter splits the Block.
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        if (!cursorBelowQuestion(editor)) return false;
        editor.commands.scrollIntoView();
        return true;
      },
    };
  },
});
