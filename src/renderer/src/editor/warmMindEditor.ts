import { Editor, getSchema } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../../core/api";
import { noteExtensions } from "./noteSchema";

/** Wait after first paint before warming so cold launch and initial window setup stay untouched. */
const START_SETTLE_MS = 1800;
/** Minimum quiet window after a key or pointer event before running a warm-up slice. */
const INPUT_QUIET_MS = 200;

interface NavigatorWithScheduling {
  scheduling?: {
    isInputPending?: () => boolean;
  };
}

export interface WarmMindEditorOptions {
  afterPaint?: boolean;
  settleMs?: number;
  inputQuietMs?: number;
}

let scheduled = false;
let warmed = false;
let mindEditorCreated = false;
let generation = 0;
const pendingCancels = new Set<() => void>();

function cancelPending(): void {
  for (const cancel of [...pendingCancels]) cancel();
  pendingCancels.clear();
}

/** Stops any remaining idle warm-up once a real Note editor has been built. */
export function markMindEditorCreated(): void {
  mindEditorCreated = true;
  cancelPending();
}

function waitForIdleTurn(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let id: number | ReturnType<typeof setTimeout>;
    const finish = () => {
      if (settled) return;
      settled = true;
      pendingCancels.delete(cancel);
      resolve();
    };
    const cancel = () => {
      if (settled) return;
      if (typeof cancelIdleCallback === "function" && typeof id === "number") {
        cancelIdleCallback(id);
      } else {
        clearTimeout(id);
      }
      finish();
    };
    pendingCancels.add(cancel);
    if (typeof requestIdleCallback === "function") {
      id = requestIdleCallback(finish);
    } else {
      id = setTimeout(finish, 0);
    }
  });
}

function waitDelay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pendingCancels.delete(cancel);
      resolve();
    };
    const id = setTimeout(finish, ms);
    const cancel = () => {
      clearTimeout(id);
      finish();
    };
    pendingCancels.add(cancel);
  });
}

function waitAfterPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") return Promise.resolve();
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function isInputPendingNow(): boolean {
  const nav =
    typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithScheduling) : null;
  return nav?.scheduling?.isInputPending?.() === true;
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
 * Warms the cold first-Note paths (Yjs/random, 2D canvas, TipTap schema/extensions, ProseMirror
 * view, and linkifyjs TLD trie) one short slice per true idle callback after launch has settled,
 * yielding whenever user input is pending or recent (#1741).
 */
export async function warmMindEditor(options?: WarmMindEditorOptions): Promise<void> {
  if (warmed || mindEditorCreated) return;
  const gen = generation;
  const settleMs = options?.settleMs ?? START_SETTLE_MS;
  const inputQuietMs = options?.inputQuietMs ?? INPUT_QUIET_MS;
  let lastInputAt = -Infinity;
  const onInput = () => {
    lastInputAt = performance.now();
  };
  const target = typeof window !== "undefined" ? window : null;
  target?.addEventListener?.("keydown", onInput, true);
  target?.addEventListener?.("pointerdown", onInput, true);
  try {
    if (options?.afterPaint !== false) await waitAfterPaint();
    if (gen !== generation || mindEditorCreated || warmed) return;
    if (settleMs > 0) await waitDelay(settleMs);
    for (const slice of WARM_SLICES) {
      while (true) {
        if (gen !== generation || mindEditorCreated || warmed) return;
        await waitForIdleTurn();
        if (gen !== generation || mindEditorCreated || warmed) return;
        const sinceInput = performance.now() - lastInputAt;
        if (isInputPendingNow()) continue;
        if (sinceInput < inputQuietMs) {
          await waitDelay(Math.max(16, Math.ceil(inputQuietMs - sinceInput)));
          continue;
        }
        break;
      }
      try {
        slice();
      } catch (error: unknown) {
        console.warn("Could not warm Note editor during idle:", error);
        return;
      }
    }
    if (gen === generation) warmed = true;
  } finally {
    target?.removeEventListener?.("keydown", onInput, true);
    target?.removeEventListener?.("pointerdown", onInput, true);
  }
}

/** Schedules `warmMindEditor` once per window after launch has painted and settled. */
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
  cancelPending();
}
