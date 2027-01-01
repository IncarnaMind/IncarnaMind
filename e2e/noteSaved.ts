import { expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD } from "../src/core/api";
import { frontMind } from "./app";

export async function savedAsShown(window: Page, mindId: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  const read = async () => {
    const state = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const opened = await core.openMind(id);
      await core.closeMind(id);
      return Array.from(opened.state);
    }, mindId);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(state));
      return yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(MIND_CONTENT_FIELD));
    } finally {
      doc.destroy();
    }
  };
  await expect
    .poll(async () => {
      const content = await read();
      return editor.evaluate((dom, json) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.schema.nodeFromJSON(json).eq(note.state.doc);
      }, content);
    })
    .toBe(true);
  return editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON());
}
