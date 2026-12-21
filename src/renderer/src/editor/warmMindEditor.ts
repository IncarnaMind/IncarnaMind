import { Editor, getSchema } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../../core/api";
import { noteExtensions } from "./noteSchema";

let scheduled = false;
let warmed = false;
let mindEditorCreated = false;
let generation = 0;

/** Stops any remaining idle warm-up once a real Note editor has been built. */
export function markMindEditorCreated(): void {
  mindEditorCreated = true;
}

function waitForIdleTurn(timeout = 250): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function waitAfterPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") return Promise.resolve();
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

const WARM_SLICES: readonly (() => void)[] = [
  () => {
    const doc = new Y.Doc();
    Y.encodeStateAsUpdate(doc);
    doc.destroy();
  },
  () => {
    if (typeof document === "undefined") return;
    document.createElement("canvas").getContext("2d")?.measureText("a");
  },
  () => {
    getSchema(noteExtensions({ uniqueIds: false }));
  },
  () => {
    if (typeof document === "undefined") return;
    const doc = new Y.Doc();
    const element = document.createElement("div");
    const editor = new Editor({
      element,
      editable: false,
      enableCoreExtensions: { clipboardTextSerializer: false },
      extensions: [
        ...noteExtensions({ uniqueIds: false }),
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ],
    });
    try {
      editor.view.dispatch(editor.state.tr.insertText("a "));
    } finally {
      editor.destroy();
      doc.destroy();
    }
  },
];

/**
 * Warms the cold first-Note paths (Yjs/random, TipTap schema/extensions, ProseMirror view, and
 * linkifyjs TLD trie) one short slice per idle callback so the first new Note after launch matches
 * a warm one without slowing initial paint (#1741).
 */
export async function warmMindEditor(options?: { afterPaint?: boolean }): Promise<void> {
  if (warmed || mindEditorCreated) return;
  const gen = generation;
  if (options?.afterPaint !== false) await waitAfterPaint();
  for (const slice of WARM_SLICES) {
    await waitForIdleTurn();
    if (gen !== generation || mindEditorCreated || warmed) return;
    try {
      slice();
    } catch (error: unknown) {
      console.warn("Could not warm Note editor during idle:", error);
      return;
    }
  }
  if (gen === generation) warmed = true;
}

/** Schedules `warmMindEditor` once per window after launch has painted. */
export function scheduleWarmMindEditor(): void {
  if (scheduled || warmed || mindEditorCreated) return;
  scheduled = true;
  void warmMindEditor();
}

export function resetWarmMindEditorForTests(): void {
  generation += 1;
  scheduled = false;
  warmed = false;
  mindEditorCreated = false;
}
