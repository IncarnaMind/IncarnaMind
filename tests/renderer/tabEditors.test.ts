import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { MindEditorHost } from "../../src/renderer/src/editor/mindEditorHost";

const endListeners = new Set<(tabId: string, mindId: string) => void>();
vi.mock("../../src/renderer/src/tabCopies", () => ({
  onTabCopyEnd: (listener: (tabId: string, mindId: string) => void) => {
    endListeners.add(listener);
    return () => endListeners.delete(listener);
  },
}));

import {
  acquireTabEditor,
  destroyTabEditor,
  holdMountedTabEditor,
  hostOfEditor,
  MAX_KEPT_EDITORS,
  resetTabEditors,
} from "../../src/renderer/src/tabEditors";

function fakeEditor(): { editor: Editor; host: MindEditorHost } {
  let destroyed = false;
  const editor = {
    get isDestroyed() {
      return destroyed;
    },
    destroy() {
      destroyed = true;
    },
  } as unknown as Editor;
  const host = { dragHandle: null } as unknown as MindEditorHost;
  return { editor, host };
}

afterEach(() => {
  resetTabEditors();
});

describe("tabEditors", () => {
  test("reuses a kept editor for the same tab, mind, doc, readOnly and history", () => {
    const doc = new Y.Doc();
    let built = 0;
    const first = acquireTabEditor(
      "tab-1",
      "mind-1",
      { doc, readOnly: false, history: null },
      () => {
        built += 1;
        return fakeEditor();
      },
    );
    const second = acquireTabEditor(
      "tab-1",
      "mind-1",
      { doc, readOnly: false, history: null },
      () => {
        built += 1;
        return fakeEditor();
      },
    );
    expect(built).toBe(1);
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.editor).toBe(first.editor);
    expect(hostOfEditor(first.editor)).toBe(first.host);
    expect((first.editor as unknown as { keepAlive?: boolean }).keepAlive).toBe(true);
  });

  test("rebuilds and destroys the previous editor when doc or readOnly changes", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const first = acquireTabEditor(
      "tab-1",
      "mind-1",
      { doc: docA, readOnly: false, history: null },
      fakeEditor,
    );
    const second = acquireTabEditor(
      "tab-1",
      "mind-1",
      { doc: docB, readOnly: false, history: null },
      fakeEditor,
    );
    expect(second.reused).toBe(false);
    expect(second.editor).not.toBe(first.editor);
    expect(first.editor.isDestroyed).toBe(true);
  });

  test("defers destroying a mounted editor until after unmount cleanups, and cleans up when a tab copy ends", async () => {
    const doc = new Y.Doc();
    const { editor } = acquireTabEditor(
      "tab-1",
      "mind-1",
      { doc, readOnly: false, history: null },
      fakeEditor,
    );
    const unmountLayout = holdMountedTabEditor("tab-1", "mind-1", editor);
    const unmountPassive = holdMountedTabEditor("tab-1", "mind-1", editor);
    destroyTabEditor("tab-1", "mind-1");
    expect(editor.isDestroyed).toBe(false);
    unmountLayout();
    expect(editor.isDestroyed).toBe(false);
    unmountPassive();
    // Stays alive synchronously so child cleanups in the same commit still see editor.view.
    expect(editor.isDestroyed).toBe(false);
    await Promise.resolve();
    expect(editor.isDestroyed).toBe(true);
    expect((editor as unknown as { keepAlive?: boolean }).keepAlive).toBe(false);

    const closed = acquireTabEditor(
      "tab-2",
      "mind-2",
      { doc, readOnly: false, history: null },
      fakeEditor,
    );
    for (const listener of endListeners) listener("tab-2", "mind-2");
    expect(closed.editor.isDestroyed).toBe(true);
  });

  test("evicts the least-recently-used unmounted editor beyond MAX_KEPT_EDITORS without evicting mounted ones", () => {
    const created: { tabId: string; editor: Editor }[] = [];
    const doc = new Y.Doc();
    const first = acquireTabEditor(
      "tab-0",
      "mind-0",
      { doc, readOnly: false, history: null },
      fakeEditor,
    );
    const unmountFirst = holdMountedTabEditor("tab-0", "mind-0", first.editor);
    created.push({ tabId: "tab-0", editor: first.editor });

    for (let i = 1; i <= MAX_KEPT_EDITORS; i++) {
      const entry = acquireTabEditor(
        `tab-${i}`,
        `mind-${i}`,
        { doc, readOnly: false, history: null },
        fakeEditor,
      );
      created.push({ tabId: `tab-${i}`, editor: entry.editor });
    }
    // tab-0 is mounted so it stays; tab-1 (oldest unmounted) is evicted.
    expect(created[0]?.editor.isDestroyed).toBe(false);
    expect(created[1]?.editor.isDestroyed).toBe(true);
    expect(created[2]?.editor.isDestroyed).toBe(false);
    unmountFirst();
  });
});
