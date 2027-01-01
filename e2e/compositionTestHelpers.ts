import { expect, type Page } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import { frontMind } from "./app";
import { readContent } from "./audit/editorKeyHelpers";

export async function savedCompositionNote(window: Page, id: string): Promise<JSONContent> {
  const editor = frontMind(window).getByTestId("mind-editor");
  let content: JSONContent | undefined;
  await expect
    .poll(
      async () => {
        const value = (await readContent(window, id)) as JSONContent;
        content = value;
        return editor.evaluate((dom, json) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          return note.schema.nodeFromJSON(json).eq(note.state.doc);
        }, value);
      },
      { timeout: 5000 },
    )
    .toBe(true);
  if (!content) throw new Error("The saved Note is missing.");
  return editor.evaluate(
    (dom, json) => (dom as unknown as { editor: Editor }).editor.schema.nodeFromJSON(json).toJSON(),
    content,
  );
}
