import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import {
  appliedChangeRecordOf,
  writeAppliedChangeRecord,
} from "../../src/shared/appliedChangeRecord";
import { markKeyOf } from "../../src/shared/markKeys";
import { recordProposalRequest } from "../../src/shared/proposals";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "getSelection", { value: () => null });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  Node: page.defaultView.Node,
  Element: page.defaultView.Element,
  HTMLElement: page.defaultView.HTMLElement,
  DOMParser: page.defaultView.DOMParser,
  DocumentFragment: page.defaultView.DocumentFragment,
  Text: page.defaultView.Text,
  Range: page.defaultView.Range,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});

const coreMock = vi.hoisted(() => ({
  on: vi.fn(() => () => undefined),
  saveCheckpoint: vi.fn(async () => ({ id: "cp-before" })),
  listCheckpoints: vi.fn(async () => ({
    checkpoints: [] as { id: string; reason: string; createdAt: string }[],
    currentId: null as string | null,
  })),
  restoreCheckpoint: vi.fn(async () => ({ restored: true })),
  undoAskedChanges: vi.fn(async () => null as unknown),
  redoAskedChanges: vi.fn(async () => null as unknown),
  releaseAskedChanges: vi.fn(async () => undefined),
  recordAiUse: vi.fn(async () => undefined),
  applyMindUpdate: vi.fn(async () => undefined),
}));

vi.mock("../../src/renderer/src/core", () => ({ core: coreMock }));

import { acceptCoreProposals } from "../../src/core/agents/reviseProposal";
import {
  canUndoAppliedRecord,
  undoPersistedAppliedChange,
} from "../../src/renderer/src/appliedChangePersist";
import {
  applyArrived,
  applyInsertedBlocks,
  hasLiveUndoForRecord,
  undoAppliedChange,
} from "../../src/renderer/src/appliedEdits";
import { AppliedEditLine } from "../../src/renderer/src/editor/appliedEditLine";
import { undoStackOf } from "../../src/renderer/src/editor/editorUndo";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";

const openEditors: Editor[] = [];

function createEditor(paragraphs: { id: string; text: string }[]): { editor: Editor; doc: Y.Doc } {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (const each of paragraphs) {
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, each.id);
    const t = new Y.XmlText();
    t.insert(0, each.text);
    p.insert(0, [t]);
    blocks.insert(blocks.length, [p]);
  }
  const editor = new Editor({
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
      AppliedEditLine,
    ],
  });
  openEditors.push(editor);
  return { editor, doc };
}

function paragraphTexts(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.forEach((node) => {
    out.push(node.textContent);
  });
  return out;
}

function addProposalOnFirstBlock(doc: Y.Doc, requestId: string, oldText: string, newText: string) {
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const first = blocks.get(0);
  if (!(first instanceof Y.XmlElement)) throw new Error("missing first block");
  const text = first.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("missing first text");
  doc.transact(() => {
    text.delete(0, text.length);
    text.insert(0, oldText, { [PROPOSAL_DELETE_MARK]: { id: "prop-1", request: requestId } });
    text.insert(text.length, newText, {
      [PROPOSAL_INSERT_MARK]: { id: "prop-1", request: requestId },
    });
    recordProposalRequest(doc, requestId, {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "pair-1",
      createdAt: "2026-12-06T10:00:00.000Z",
      requested: "edit",
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  coreMock.saveCheckpoint.mockResolvedValue({ id: "cp-before" });
  coreMock.listCheckpoints.mockResolvedValue({ checkpoints: [], currentId: null });
  coreMock.restoreCheckpoint.mockResolvedValue({ restored: true });
  coreMock.undoAskedChanges.mockResolvedValue(null);
});

afterEach(() => {
  while (openEditors.length > 0) openEditors.pop()?.destroy();
});

describe("Applied-change persistence & Undo safety (#4196 review)", () => {
  test("Thread 2: Undo after typing in another paragraph reverses only the AI change and preserves later User typing", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
    ]);
    addProposalOnFirstBlock(doc, "req-1", "Tides rise twice a day.", "Tides rise TWICE a day.");
    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-1"]),
      { created: false, changed: 1, wrote: 0, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise TWICE a day.",
      "Harbour staff post the schedule.",
    ]);

    // User types in paragraph 2 after the AI edit.
    const endPos = editor.state.doc.content.size - 1;
    editor.commands.insertContentAt(endPos, " Updated.");
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise TWICE a day.",
      "Harbour staff post the schedule. Updated.",
    ]);

    // Simulate restart / live undo no longer on top: Undo must revert ONLY blk-1 and keep " Updated."
    const undone = await undoAppliedChange(editor, "mind-1", doc);
    expect(undone).toBe(true);
    expect(coreMock.restoreCheckpoint).not.toHaveBeenCalled();
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise twice a day.",
      "Harbour staff post the schedule. Updated.",
    ]);
    expect(appliedChangeRecordOf(doc)).toBeNull();
  });

  test("Thread 3: Put in Note after AI edit A does not let Undo on A's card remove B instead of A", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Original line." },
      { id: "blk-2", text: "Second line." },
    ]);
    addProposalOnFirstBlock(doc, "req-A", "Original line.", "AI edited line.");
    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-A"]),
        { created: false, changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    const recordA = appliedChangeRecordOf(doc);
    expect(recordA).not.toBeNull();

    // Put in Note inserts reply B as the newest live edit without replacing A's persisted record.
    applyInsertedBlocks(editor, "mind-1", () => {
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-B");
      const t = new Y.XmlText();
      t.insert(0, "Inserted reply B.");
      p.insert(0, [t]);
      blocks.insert(blocks.length, [p]);
      return ["blk-B"];
    });
    expect(paragraphTexts(editor)).toEqual([
      "AI edited line.",
      "Second line.",
      "Inserted reply B.",
    ]);

    // Clicking Undo on A's card must undo A (blk-1) and keep reply B (blk-B) intact!
    const undone = await undoAppliedChange(editor, "mind-1", doc);
    expect(undone).toBe(true);
    expect(paragraphTexts(editor)).toEqual(["Original line.", "Second line.", "Inserted reply B."]);
    expect(appliedChangeRecordOf(doc)).toBeNull();
  });

  test("Thread 4: keeps the persisted record when live Undo rejects or is refused", async () => {
    const { editor, doc } = createEditor([{ id: "blk-1", text: "AI edited line." }]);
    writeAppliedChangeRecord(doc.getMap(MIND_SETTINGS_FIELD), {
      id: "rec-live",
      agent: "Claude Code",
      appliedAt: "2026-12-06T10:00:00.000Z",
      blockIds: ["blk-1"],
      changed: 1,
      added: 0,
      tables: 0,
      checkpointId: "cp-before",
    });

    // Live Undo matches the record, tries to run, and fails/is refused.
    const undone = await undoPersistedAppliedChange(editor, "mind-1", doc, async () => "failed");
    expect(undone).toBe(false);
    expect(coreMock.restoreCheckpoint).not.toHaveBeenCalled();
    expect(appliedChangeRecordOf(doc)?.id).toBe("rec-live");
  });

  test("Thread 5: checkpoint fallback never restores a post-change idle checkpoint and keeps the record when none is eligible", async () => {
    const { editor, doc } = createEditor([{ id: "blk-1", text: "Captured agent edit." }]);
    writeAppliedChangeRecord(doc.getMap(MIND_SETTINGS_FIELD), {
      id: "rec-captured",
      agent: "Claude Code",
      appliedAt: "2026-12-06T10:00:00.000Z",
      blockIds: ["blk-1"],
      changed: 1,
      added: 0,
      tables: 0,
      checkpointId: null,
    });
    coreMock.listCheckpoints.mockResolvedValue({
      checkpoints: [{ id: "cp-after-idle", reason: "idle", createdAt: "2026-12-06T10:05:00.000Z" }],
      currentId: "cp-after-idle",
    });

    const undone = await undoPersistedAppliedChange(
      editor,
      "mind-1",
      doc,
      async () => "unavailable",
    );
    expect(undone).toBe(false);
    expect(coreMock.restoreCheckpoint).not.toHaveBeenCalled();
    // Record must NOT be cleared while the change stays applied!
    expect(appliedChangeRecordOf(doc)?.id).toBe("rec-captured");
  });

  test("edited-since case: when the AI-changed block is edited afterward, no Undo is offered and text is not overwritten", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
    ]);
    addProposalOnFirstBlock(doc, "req-edit", "Tides rise twice a day.", "Tides rise TWICE a day.");
    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-edit"]),
        { created: false, changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();

    // User edits the AI-changed paragraph itself.
    editor.commands.insertContentAt(2, "Now ");
    expect(paragraphTexts(editor)[0]).toContain("Now ");

    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(canUndoAppliedRecord(doc, record, hasLiveUndoForRecord(editor, record.id))).toBe(false);
    expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(false);
    expect(paragraphTexts(editor)[0]).toContain("Now ");
    expect(appliedChangeRecordOf(doc)?.id).toBe(record.id);
  });

  test("core-applied change saves exact block revert so Undo reverses only it and keeps later typing elsewhere", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
    ]);
    addProposalOnFirstBlock(doc, "req-core", "Tides rise twice a day.", "Tides rise TWICE a day.");
    acceptCoreProposals(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      (ref) => ref.request === "req-core",
      "req-core",
      "Claude Code",
      "2026-12-06T10:00:00.000Z",
      { changed: 1, added: 0, tables: 0, firstBlockId: "blk-1" },
    );
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise TWICE a day.",
      "Harbour staff post the schedule.",
    ]);

    // User types in paragraph 2 afterward.
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " Later note.");
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise TWICE a day.",
      "Harbour staff post the schedule. Later note.",
    ]);

    expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
    expect(coreMock.restoreCheckpoint).not.toHaveBeenCalled();
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise twice a day.",
      "Harbour staff post the schedule. Later note.",
    ]);
    expect(appliedChangeRecordOf(doc)).toBeNull();
  });

  test("live Undo clears the persisted marker and live Redo brings it back with the change", async () => {
    const { editor, doc } = createEditor([{ id: "blk-1", text: "Tides rise twice a day." }]);
    addProposalOnFirstBlock(doc, "req-redo", "Tides rise twice a day.", "Tides rise TWICE a day.");
    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-redo"]),
        { created: false, changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    const savedId = appliedChangeRecordOf(doc)?.id;
    expect(savedId).toBeTruthy();

    const stack = undoStackOf(editor);
    expect(stack).not.toBeNull();
    stack?.undo();
    expect(paragraphTexts(editor)).toEqual(["Tides rise twice a day."]);
    expect(appliedChangeRecordOf(doc)).toBeNull();

    stack?.redo();
    expect(paragraphTexts(editor)).toEqual(["Tides rise TWICE a day."]);
    expect(appliedChangeRecordOf(doc)?.id).toBe(savedId);
  });

  test("strips keyed proposal marks (proposalDelete--hash / proposalInsert--hash) when snapshotting pre-accept blocks", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
    ]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const first = blocks.get(0);
    if (!(first instanceof Y.XmlElement)) throw new Error("missing first block");
    const text = first.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("missing first text");
    const delKey = markKeyOf(PROPOSAL_DELETE_MARK, { id: "prop-k", request: "req-k" });
    const insKey = markKeyOf(PROPOSAL_INSERT_MARK, { id: "prop-k", request: "req-k" });
    doc.transact(() => {
      text.delete(0, text.length);
      text.insert(0, "Tides", { bold: {} });
      text.insert(text.length, " rise ", { bold: null });
      text.insert(text.length, "twice", { [delKey]: { id: "prop-k", request: "req-k" } });
      text.insert(text.length, "TWICE", {
        [delKey]: null,
        [insKey]: { id: "prop-k", request: "req-k" },
      });
      text.insert(text.length, " a day.", { [insKey]: null });
      recordProposalRequest(doc, "req-k", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-06T10:00:00.000Z",
        requested: "edit",
      });
    });

    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-k"]),
        { created: false, changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " Updated.");

    expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise twice a day.",
      "Harbour staff post the schedule. Updated.",
    ]);
    const restoredBlock = blocks.get(0);
    expect(restoredBlock instanceof Y.XmlElement).toBe(true);
    if (restoredBlock instanceof Y.XmlElement) {
      const restoredText = restoredBlock.get(0);
      expect(restoredText instanceof Y.XmlText).toBe(true);
      if (restoredText instanceof Y.XmlText) {
        expect(restoredText.toDelta()).toEqual([
          { insert: "Tides", attributes: { bold: {} } },
          { insert: " rise twice a day." },
        ]);
      }
    }
  });
});
