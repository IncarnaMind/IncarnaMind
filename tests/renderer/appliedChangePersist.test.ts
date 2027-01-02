import { readFileSync } from "node:fs";
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type BlockOrigin,
  CITATION_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MIND_GIVEN_ORIGINS_FIELD,
  MIND_ORIGINS_FIELD,
  MIND_REPLACED_ORIGINS_FIELD,
  MIND_SETTINGS_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { isRecord } from "../../src/core/errors";
import { messageReference } from "../../src/core/references";
import {
  diffFragmentSnapshots,
  snapshotFragment,
  snapshotHash,
} from "../../src/shared/appliedBlockRevert";
import {
  appliedChangeRecordOf,
  writeAppliedChangeRecord,
} from "../../src/shared/appliedChangeRecord";
import { originOf, setOrigins } from "../../src/shared/blockOrigins";
import { markKeyOf } from "../../src/shared/markKeys";
import { decideProposals, recordProposalRequest, targetHash } from "../../src/shared/proposals";

function setOriginsOf(
  doc: Y.Doc,
  request: string,
  blockIds: readonly string[],
  origin: BlockOrigin,
): void {
  const origins = doc.getMap<unknown>(MIND_ORIGINS_FIELD);
  const replaced = doc.getMap<unknown>(MIND_REPLACED_ORIGINS_FIELD);
  const kept = replaced.get(request);
  const before: Record<string, unknown> = isRecord(kept) ? { ...kept } : {};
  for (const blockId of blockIds) {
    if (origins.has(blockId) && !(blockId in before)) before[blockId] = origins.get(blockId);
  }
  doc.transact(() => {
    if (Object.keys(before).length > 0) replaced.set(request, before);
    doc.getMap<unknown>(MIND_GIVEN_ORIGINS_FIELD).set(request, {
      from: origin.from,
      question: origin.question,
    });
    setOrigins(doc, blockIds, origin);
  });
}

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
import { setProposal } from "../../src/core/proposals/write";
import {
  appliedRecordUndoState,
  canUndoAppliedRecord,
  hasVersionFromBefore,
  persistAppliedChange,
  undoPersistedAppliedChange,
} from "../../src/renderer/src/appliedChangePersist";
import {
  applyArrived,
  applyInsertedBlocks,
  hasLiveUndoForRecord,
  undoAppliedChange,
} from "../../src/renderer/src/appliedEdits";
import {
  AppliedEditLine,
  appliedLineIn,
  setAppliedLine,
} from "../../src/renderer/src/editor/appliedEditLine";
import { undoStateOnce } from "../../src/renderer/src/editor/appliedUndoState";
import { useCardFollowUps } from "../../src/renderer/src/editor/changeCardFollowUp";
import { describeAppliedChange } from "../../src/renderer/src/editor/changeCards";
import { undoStackOf } from "../../src/renderer/src/editor/editorUndo";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, pendingIn } from "../../src/renderer/src/editor/proposalReview";
import { resolveProposalsIn } from "../../src/renderer/src/editWithAi";
import { useNoteAsks } from "../../src/renderer/src/ownAiInNote";
import { translate } from "../../src/shared/i18n";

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

function addProposalOnFirstBlock(
  doc: Y.Doc,
  requestId: string,
  oldText: string,
  newText: string,
  at = { index: 0, id: "prop-1" },
) {
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const first = blocks.get(at.index);
  if (!(first instanceof Y.XmlElement)) throw new Error("missing block");
  const text = first.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("missing block text");
  doc.transact(() => {
    text.delete(0, text.length);
    text.insert(0, oldText, { [PROPOSAL_DELETE_MARK]: { id: at.id, request: requestId } });
    text.insert(text.length, newText, {
      [PROPOSAL_INSERT_MARK]: { id: at.id, request: requestId },
      [GENERATED_MARK]: {},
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
      { changed: 1, wrote: 0, tables: 0 },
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
        { changed: 1, wrote: 0, tables: 0 },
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
        { changed: 1, wrote: 0, tables: 0 },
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
        { changed: 1, wrote: 0, tables: 0 },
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
        { changed: 1, wrote: 0, tables: 0 },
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

  test("does not clear a newer record B if it arrives while Undo for A is awaiting live Undo (#4196 appliedChangePersist.ts:220)", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "A after." },
      { id: "blk-2", text: "B after." },
    ]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    writeAppliedChangeRecord(doc.getMap(MIND_SETTINGS_FIELD), {
      id: "rec-A",
      agent: "Claude Code",
      appliedAt: "2026-12-06T10:00:00.000Z",
      blockIds: ["blk-1"],
      changed: 1,
      added: 0,
      tables: 0,
      checkpointId: null,
      revert: [
        {
          id: "blk-1",
          before: { name: "paragraph", attrs: { id: "blk-1" }, children: [{ text: "A before." }] },
          afterHash: snapshotHash({
            name: "paragraph",
            attrs: { id: "blk-1" },
            children: [{ text: "A after." }],
          }),
          prevBlockId: null,
          nextBlockId: "blk-2",
        },
      ],
    });

    // Case 1: live Undo resolves "undone" AFTER record B has already replaced record A.
    const undoneLive = await undoPersistedAppliedChange(editor, "mind-1", doc, async () => {
      writeAppliedChangeRecord(doc.getMap(MIND_SETTINGS_FIELD), {
        id: "rec-B",
        agent: "Claude Code",
        appliedAt: "2026-12-06T10:01:00.000Z",
        blockIds: ["blk-2"],
        changed: 1,
        added: 0,
        tables: 0,
        checkpointId: null,
      });
      return "undone";
    });
    expect(undoneLive).toBe(true);
    expect(appliedChangeRecordOf(doc)?.id).toBe("rec-B");
    // A record without revert snapshot reports "unavailable", NOT "edited-since".
    const recB = appliedChangeRecordOf(doc);
    expect(recB).not.toBeNull();
    if (recB) expect(appliedRecordUndoState(doc, recB, false)).toBe("unavailable");

    // Case 2: exact fallback must NOT run or clear rec-C if rec-C arrived while awaiting tryLiveUndo.
    writeAppliedChangeRecord(doc.getMap(MIND_SETTINGS_FIELD), {
      id: "rec-A2",
      agent: "Claude Code",
      appliedAt: "2026-12-06T10:02:00.000Z",
      blockIds: ["blk-1"],
      changed: 1,
      added: 0,
      tables: 0,
      checkpointId: null,
      revert: [
        {
          id: "blk-1",
          before: { name: "paragraph", attrs: { id: "blk-1" }, children: [{ text: "A before." }] },
          afterHash: snapshotHash({
            name: "paragraph",
            attrs: { id: "blk-1" },
            children: [{ text: "A after." }],
          }),
          prevBlockId: null,
          nextBlockId: "blk-2",
        },
      ],
    });
    const undoneFallback = await undoPersistedAppliedChange(editor, "mind-1", doc, async () => {
      writeAppliedChangeRecord(doc.getMap(MIND_SETTINGS_FIELD), {
        id: "rec-C",
        agent: "Claude Code",
        appliedAt: "2026-12-06T10:03:00.000Z",
        blockIds: ["blk-2"],
        changed: 1,
        added: 0,
        tables: 0,
        checkpointId: null,
      });
      return "unavailable";
    });
    expect(undoneFallback).toBe(false);
    expect(appliedChangeRecordOf(doc)?.id).toBe("rec-C");
    expect((blocks.get(0) as Y.XmlElement).toString()).toContain("A after.");
  });

  test("keeps exact durable Undo for a 70,000-character paragraph rewrite (#4196 appliedBlockRevert.ts:223)", async () => {
    const oldBig = "A".repeat(70_000);
    const newBig = "B".repeat(70_000);
    const { editor, doc } = createEditor([
      { id: "blk-1", text: oldBig },
      { id: "blk-2", text: "Tail note." },
    ]);
    addProposalOnFirstBlock(doc, "req-big", oldBig, newBig);
    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-big"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " Kept.");
    const rec = appliedChangeRecordOf(doc);
    expect(rec?.revert?.length).toBe(1);
    expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
    expect(paragraphTexts(editor)).toEqual([oldBig, "Tail note. Kept."]);
  });

  test("restores a deleted block before its following anchor when its predecessor was deleted, and refuses when neither anchor exists (#4196 appliedBlockRevert.ts:318)", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-A", text: "Alpha" },
      { id: "blk-B", text: "Bravo" },
      { id: "blk-C", text: "Charlie" },
      { id: "blk-D", text: "Delta" },
    ]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const blkB = blocks.get(1);
    if (!(blkB instanceof Y.XmlElement)) throw new Error("missing B");
    doc.transact(() => {
      setProposal(blkB, { id: "prop-del", request: "req-del", kind: "delete" });
      recordProposalRequest(doc, "req-del", {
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
        new Set(["req-del"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    expect(paragraphTexts(editor)).toEqual(["Alpha", "Charlie", "Delta"]);

    // User deletes predecessor A, then exact Undo (as after restart) must put Bravo BEFORE Charlie!
    doc.transact(() => {
      blocks.delete(0, 1);
    });
    expect(paragraphTexts(editor)).toEqual(["Charlie", "Delta"]);

    expect(await undoPersistedAppliedChange(editor, "mind-1", doc, async () => "unavailable")).toBe(
      true,
    );
    expect(paragraphTexts(editor)).toEqual(["Bravo", "Charlie", "Delta"]);

    // Now test when BOTH predecessor A and follower C are gone: Undo must refuse and leave Delta untouched.
    const { editor: editor2, doc: doc2 } = createEditor([
      { id: "blk-A", text: "Alpha" },
      { id: "blk-B", text: "Bravo" },
      { id: "blk-C", text: "Charlie" },
      { id: "blk-D", text: "Delta" },
    ]);
    const blocks2 = doc2.getXmlFragment(MIND_CONTENT_FIELD);
    const blkB2 = blocks2.get(1);
    if (!(blkB2 instanceof Y.XmlElement)) throw new Error("missing B2");
    doc2.transact(() => {
      setProposal(blkB2, { id: "prop-del2", request: "req-del2", kind: "delete" });
      recordProposalRequest(doc2, "req-del2", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-06T10:00:00.000Z",
        requested: "edit",
      });
    });
    expect(
      applyArrived(
        editor2,
        "mind-1",
        new Set(["req-del2"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    // User deletes BOTH A and C, leaving only D.
    doc2.transact(() => {
      blocks2.delete(0, 2);
    });
    expect(paragraphTexts(editor2)).toEqual(["Delta"]);
    const rec2 = appliedChangeRecordOf(doc2);
    expect(rec2).not.toBeNull();
    if (rec2) {
      expect(canUndoAppliedRecord(doc2, rec2, false)).toBe(false);
    }
    expect(
      await undoPersistedAppliedChange(editor2, "mind-1", doc2, async () => "unavailable"),
    ).toBe(false);
    expect(paragraphTexts(editor2)).toEqual(["Delta"]);
  });

  test("bulk and direct resolveProposalsIn skip cards with a busy follow-up while leaving unrelated cards actionable (#4196 ChangeCardView.tsx:184)", () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "First line." },
      { id: "blk-2", text: "Second line." },
    ]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p1 = blocks.get(0) as Y.XmlElement;
    const p2 = blocks.get(1) as Y.XmlElement;
    const t1 = p1.get(0) as Y.XmlText;
    const t2 = p2.get(0) as Y.XmlText;
    doc.transact(() => {
      t1.delete(0, t1.length);
      t1.insert(0, "First line.", { [PROPOSAL_DELETE_MARK]: { id: "prop-A", request: "req-1" } });
      t1.insert(t1.length, "First AI.", {
        [PROPOSAL_DELETE_MARK]: null,
        [PROPOSAL_INSERT_MARK]: { id: "prop-A", request: "req-1" },
      });
      t2.delete(0, t2.length);
      t2.insert(0, "Second line.", { [PROPOSAL_DELETE_MARK]: { id: "prop-B", request: "req-1" } });
      t2.insert(t2.length, "Second AI.", {
        [PROPOSAL_DELETE_MARK]: null,
        [PROPOSAL_INSERT_MARK]: { id: "prop-B", request: "req-1" },
      });
      recordProposalRequest(doc, "req-1", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-06T10:00:00.000Z",
      });
    });

    useNoteAsks.setState({
      byConversation: {
        "conv-1": {
          conversationId: "conv-1",
          mindId: "mind-1",
          turnId: "turn-1",
          pairingId: "pair-1",
          agent: "Claude Code",
          state: "working",
          doing: null,
          startedAt: "2026-12-06T10:00:00.000Z",
          problem: null,
          versions: null,
          reply: "",
          citations: [],
          checkDoc: null,
          changed: 0,
          waiting: [],
          made: [],
          quiet: false,
          documentsFound: 0,
          questions: [],
          mode: null,
          queued: [],
          held: [],
          asked: { words: "Make it shorter", quote: "Replace", selection: null },
        },
      },
      pendingByPairing: {},
      endedByTurn: {},
      lastByMind: {},
    });
    useCardFollowUps.setState({
      byKey: {
        "mind-1:prop-A": {
          mindId: "mind-1",
          cardId: "prop-A",
          ids: ["prop-A"],
          request: "req-1",
          conversationId: "conv-1",
          turnId: "turn-1",
          agent: "Claude Code",
          words: "Make it shorter",
          phase: "working",
          problem: null,
        },
      },
    });
    try {
      // Direct resolve on busy card A must do nothing.
      resolveProposalsIn(editor, "mind-1", ["prop-A"], "reject");
      expect(
        pendingIn(editor.state)
          .map((p) => p.id)
          .sort(),
      ).toEqual(["prop-A", "prop-B"]);

      // Bulk "all" must accept unrelated card B and leave busy card A waiting.
      resolveProposalsIn(editor, "mind-1", "all", "accept");
      expect(pendingIn(editor.state).map((p) => p.id)).toEqual(["prop-A"]);
      expect(paragraphTexts(editor)[1]).toBe("Second AI.");
    } finally {
      useCardFollowUps.setState({ byKey: {} });
      useNoteAsks.setState({
        byConversation: {},
        pendingByPairing: {},
        endedByTurn: {},
        lastByMind: {},
      });
    }
  });

  test("unified-bar hide selector only hides applied lines and keeps ask, running, and failed lines visible (#4196 styles.css:16756)", () => {
    const { editor } = createEditor([{ id: "blk-1", text: "Paragraph one." }]);
    setAppliedLine(editor, {
      kind: "ask",
      blockId: "blk-1",
      parts: 3,
      estimate: null,
      start: () => undefined,
      cancel: () => undefined,
    });
    const askEl = editor.view.dom.querySelector<HTMLElement>(".applied-line");
    expect(askEl?.dataset.appliedKind).toBeUndefined();

    setAppliedLine(editor, {
      kind: "applied",
      blockId: "blk-1",
      blocks: { paragraphs: 1, tables: 0 },
      reason: null,
    });
    const appliedEl = editor.view.dom.querySelector<HTMLElement>(".applied-line");
    expect(appliedEl?.dataset.appliedKind).toBe("applied");

    const css = readFileSync("src/renderer/src/styles.css", "utf8").replace(/\s+/g, " ");
    expect(css).toContain(
      '.mind-editor-frame:is([data-unified-top-theirs], [data-unified-top-foot]) .applied-line[data-applied-kind="applied"]',
    );
  });

  describe("the card's Undo puts back where a Block came from (#4200)", () => {
    const answer = { from: messageReference("conv-earlier", "answer-1"), question: "When?" };
    const editing = {
      from: messageReference("conv-editing", "answer-2"),
      question: "Say it louder.",
    };
    const cameFrom = (doc: Y.Doc) => originOf(doc, "blk-1")?.from.artifactId;

    /** A Block from an earlier Answer, rewritten by another conversation as its rewrite does. */
    function rewrittenFromAnAnswer() {
      const made = createEditor([
        { id: "blk-1", text: "Tides rise twice a day." },
        { id: "blk-2", text: "Harbour staff post the schedule." },
      ]);
      setOrigins(made.doc, ["blk-1"], answer);
      addProposalOnFirstBlock(
        made.doc,
        "req-o",
        "Tides rise twice a day.",
        "Tides rise TWICE a day.",
      );
      setOriginsOf(made.doc, "req-o", ["blk-1"], editing);
      expect(cameFrom(made.doc)).toBe("conv-editing");
      return made;
    }

    test("applied in the window: Undo, then Cmd+Z and Shift+Cmd+Z take the text and its origin together", async () => {
      const { editor, doc } = rewrittenFromAnAnswer();
      expect(
        applyArrived(
          editor,
          "mind-1",
          new Set(["req-o"]),
          { changed: 1, wrote: 0, tables: 0 },
          { holds: false },
        ),
      ).toBe("applied");
      await Promise.resolve();
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, " Updated.");

      expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
      expect(paragraphTexts(editor)[0]).toBe("Tides rise twice a day.");
      expect(cameFrom(doc)).toBe("conv-earlier");

      const stack = undoStackOf(editor);
      stack?.undo();
      expect(paragraphTexts(editor)[0]).toBe("Tides rise TWICE a day.");
      expect(cameFrom(doc)).toBe("conv-editing");
      stack?.redo();
      expect(paragraphTexts(editor)[0]).toBe("Tides rise twice a day.");
      expect(cameFrom(doc)).toBe("conv-earlier");
      expect(paragraphTexts(editor)[1]).toBe("Harbour staff post the schedule. Updated.");
    });

    test("two requests in one change, the later over the earlier: Undo puts back the origin from before both", async () => {
      const { editor, doc } = rewrittenFromAnAnswer();
      setOriginsOf(doc, "req-later", ["blk-1"], {
        from: messageReference("conv-later", "answer-3"),
        question: "Again.",
      });
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const before = snapshotFragment(blocks);
      doc.transact(() => ((blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, "Now "));
      persistAppliedChange(doc, "mind-1", {
        requests: ["req-o", "req-later"],
        blockIds: ["blk-1"],
        blocks: { paragraphs: 1, tables: 0 },
        revert: diffFragmentSnapshots(before, snapshotFragment(blocks)),
      });

      const reverted = await undoPersistedAppliedChange(
        editor,
        "mind-1",
        doc,
        async () => "unavailable",
      );
      expect(reverted).toBe(true);
      expect(cameFrom(doc)).toBe("conv-earlier");
    });

    /** Two requests that gave the same Block its origin, the earlier one also waiting in the Block before or after it. */
    function twoRequestsOverOneBlock(earlierIn: "blk-0" | "blk-2") {
      const made = createEditor([
        { id: "blk-0", text: "Ferries leave at nine." },
        { id: "blk-1", text: "Tides rise twice a day." },
        { id: "blk-2", text: "Harbour staff post the schedule." },
      ]);
      const { doc } = made;
      setOrigins(doc, ["blk-1"], answer);
      const [index, text] =
        earlierIn === "blk-0" ? [0, "Ferries leave"] : [2, "Harbour staff post the schedule."];
      addProposalOnFirstBlock(doc, "req-earlier", text, `${text} Daily.`, { index, id: "prop-2" });
      setOriginsOf(doc, "req-earlier", ["blk-1", earlierIn], editing);
      addProposalOnFirstBlock(doc, "req-later", "Tides rise twice a day.", "Tides rise TWICE.", {
        index: 1,
        id: "prop-1",
      });
      setOriginsOf(doc, "req-later", ["blk-1"], {
        from: messageReference("conv-later", "answer-3"),
        question: "Shorter.",
      });
      expect(cameFrom(doc)).toBe("conv-later");
      return made;
    }

    test("two requests applied together, the later standing first: Undo puts back the origin from before both", async () => {
      const { editor, doc } = twoRequestsOverOneBlock("blk-2");
      acceptCoreProposals(
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        () => true,
        "undo-both",
        "Claude Code",
        "2026-12-17T10:00:00.000Z",
        { changed: 2, added: 0, tables: 0, firstBlockId: "blk-1" },
      );
      expect(appliedChangeRecordOf(doc)?.requests).toEqual(["req-later", "req-earlier"]);

      expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
      expect(paragraphTexts(editor)[1]).toBe("Tides rise twice a day.");
      expect(cameFrom(doc)).toBe("conv-earlier");
    });

    test("two requests rejected together, the earlier standing first: the Block gets the origin from before both", () => {
      const { doc } = twoRequestsOverOneBlock("blk-0");
      decideProposals(doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "reject");
      expect(cameFrom(doc)).toBe("conv-earlier");
    });

    test("applied in the core: the card's Undo puts the origin back with the text, and Cmd+Z takes both", async () => {
      const { editor, doc } = rewrittenFromAnAnswer();
      acceptCoreProposals(
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        (ref) => ref.request === "req-o",
        "undo-o",
        "Claude Code",
        "2026-12-17T10:00:00.000Z",
        { changed: 1, added: 0, tables: 0, firstBlockId: "blk-1" },
      );
      expect(paragraphTexts(editor)[0]).toBe("Tides rise TWICE a day.");

      expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
      expect(paragraphTexts(editor)[0]).toBe("Tides rise twice a day.");
      expect(cameFrom(doc)).toBe("conv-earlier");

      // As in a Note opened since: its Undo has never held the change.
      const stack = undoStackOf(editor);
      stack?.undo();
      expect(paragraphTexts(editor)[0]).toBe("Tides rise TWICE a day.");
      expect(cameFrom(doc)).toBe("conv-editing");
      stack?.redo();
      expect(paragraphTexts(editor)[0]).toBe("Tides rise twice a day.");
      expect(cameFrom(doc)).toBe("conv-earlier");
    });
  });

  test("the card's Undo takes the live step while it is on top, so Shift+Cmd+Z brings the change and its card back (#4200)", async () => {
    const { editor, doc } = createEditor([{ id: "blk-1", text: "Tides rise twice a day." }]);
    addProposalOnFirstBlock(doc, "req-live", "Tides rise twice a day.", "Tides rise TWICE a day.");
    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-live"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    const savedId = appliedChangeRecordOf(doc)?.id;
    expect(hasLiveUndoForRecord(editor, savedId ?? "")).toBe(true);

    expect(await undoAppliedChange(editor, "mind-1", doc)).toBe(true);
    expect(paragraphTexts(editor)).toEqual(["Tides rise twice a day."]);
    expect(appliedChangeRecordOf(doc)).toBeNull();

    undoStackOf(editor)?.redo();
    expect(paragraphTexts(editor)).toEqual(["Tides rise TWICE a day."]);
    expect(appliedChangeRecordOf(doc)?.id).toBe(savedId);
  });

  test("Undo in one window reaches the other: its card goes and its Undo does nothing (#4200)", async () => {
    const one = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
    ]);
    addProposalOnFirstBlock(
      one.doc,
      "req-two",
      "Tides rise twice a day.",
      "Tides rise TWICE a day.",
    );
    expect(
      applyArrived(
        one.editor,
        "mind-1",
        new Set(["req-two"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    const otherDoc = new Y.Doc();
    Y.applyUpdate(otherDoc, Y.encodeStateAsUpdate(one.doc));
    const other = new Editor({
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: otherDoc, field: MIND_CONTENT_FIELD }),
        ProposalReview,
        AppliedEditLine,
      ],
    });
    openEditors.push(other);
    expect(appliedChangeRecordOf(otherDoc)).not.toBeNull();

    expect(await undoAppliedChange(one.editor, "mind-1", one.doc)).toBe(true);
    Y.applyUpdate(otherDoc, Y.encodeStateAsUpdate(one.doc));
    expect(appliedChangeRecordOf(otherDoc)).toBeNull();
    expect(await undoAppliedChange(other, "mind-1", otherDoc)).toBe(false);
    expect(paragraphTexts(other)).toEqual([
      "Tides rise twice a day.",
      "Harbour staff post the schedule.",
    ]);
  });

  test("points to the version list only when it holds the note from before the change (#4200)", () => {
    const record = { appliedAt: "2026-12-17T10:00:00.000Z", checkpointId: null };
    const version = (id: string, createdAt: string, current = false) => ({
      id,
      createdAt,
      current,
      canPutBack: !current,
    });
    expect(hasVersionFromBefore([], record)).toBe(false);
    expect(
      hasVersionFromBefore([version("current", "2026-12-17T09:00:00.000Z", true)], record),
    ).toBe(false);
    expect(hasVersionFromBefore([version("after", "2026-12-17T10:00:01.000Z")], record)).toBe(
      false,
    );
    expect(hasVersionFromBefore([version("before", "2026-12-17T09:59:59.000Z")], record)).toBe(
      true,
    );
    // The Checkpoint saved for the change itself can be stamped a moment after it.
    expect(
      hasVersionFromBefore([version("cp-accept", "2026-12-17T10:00:00.040Z")], {
        ...record,
        checkpointId: "cp-accept",
      }),
    ).toBe(true);
  });

  test("naming older Citations before the change is no step of its own: one Cmd+Z takes the change back, the next what the User did before it (#4200)", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
    ]);
    const second = doc.getXmlFragment(MIND_CONTENT_FIELD).get(1) as Y.XmlElement;
    const older = new Y.XmlElement(CITATION_NODE);
    for (const [key, value] of Object.entries({
      passageId: "passage-tides",
      documentId: "tides",
      documentName: "Tides",
      contentHash: "hash-tides",
      quote: "Tides rise twice a day.",
      check: "found",
    })) {
      older.setAttribute(key, value);
    }
    doc.transact(() => second.insert(1, [older]));
    expect(older.getAttribute("id")).toBeUndefined();
    const stack = undoStackOf(editor);
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " Mine.");
    stack?.stopCapturing();
    expect(paragraphTexts(editor)[1]).toBe("Harbour staff post the schedule. Mine.");
    addProposalOnFirstBlock(doc, "req-c", "Tides rise twice a day.", "Tides rise TWICE a day.");

    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-c"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    expect(paragraphTexts(editor)[0]).toBe("Tides rise TWICE a day.");
    expect(older.getAttribute("id")).toEqual(expect.any(String));
    expect(appliedChangeRecordOf(doc)?.revert).toBeDefined();

    stack?.undo();
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise twice a day.",
      "Harbour staff post the schedule. Mine.",
    ]);
    stack?.undo();
    expect(paragraphTexts(editor)).toEqual([
      "Tides rise twice a day.",
      "Harbour staff post the schedule.",
    ]);
  });

  test("the card's Undo state is worked out again only when a Block its Undo reads changes (#4200)", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-1", text: "Tides rise twice a day." },
      { id: "blk-2", text: "Harbour staff post the schedule." },
      { id: "blk-3", text: "Ferries leave at noon." },
    ]);
    addProposalOnFirstBlock(doc, "req-s", "Tides rise twice a day.", "Tides rise TWICE a day.");
    expect(
      applyArrived(
        editor,
        "mind-1",
        new Set(["req-s"]),
        { changed: 1, wrote: 0, tables: 0 },
        { holds: false },
      ),
    ).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    if (!record) throw new Error("No applied change.");
    const work = vi.fn(appliedRecordUndoState);
    const stateOf = undoStateOnce(work);
    const end = (index: number) => {
      let at = 0;
      editor.state.doc.forEach((node, offset, each) => {
        if (each === index) at = offset + node.nodeSize - 1;
      });
      return at;
    };

    expect(stateOf(doc, editor.state.doc, record, false)).toBe("undoable");
    editor.commands.insertContentAt(end(2), " Late.");
    editor.commands.insertContentAt(end(1), " Weekly.");
    expect(stateOf(doc, editor.state.doc, record, false)).toBe("undoable");
    expect(work).toHaveBeenCalledTimes(1);

    editor.commands.insertContentAt(end(0), " Mostly.");
    expect(stateOf(doc, editor.state.doc, record, false)).toBe("edited-since");
    expect(work).toHaveBeenCalledTimes(2);
  });

  test("adding a paragraph into a blank Note describes it as Add, never Remove", async () => {
    const { editor, doc } = createEditor([{ id: "blk-empty", text: "" }]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const addedText =
      "Concurrent write marker MARK-AskB: This paragraph belongs exclusively to this Note.";
    doc.transact(() => {
      const inserted = new Y.XmlElement("paragraph");
      inserted.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-new");
      setProposal(inserted, {
        id: "prop-add",
        request: "req-add",
        kind: "insert",
        target: "",
      });
      const text = new Y.XmlText();
      text.insert(0, addedText, { [GENERATED_MARK]: {} });
      inserted.insert(0, [text]);
      blocks.insert(0, [inserted]);
      const starter = blocks.get(1);
      if (starter instanceof Y.XmlElement) {
        setProposal(starter, {
          id: "prop-add",
          request: "req-add",
          kind: "delete",
          target: "",
        });
      }
      recordProposalRequest(doc, "req-add", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-add"]),
      { changed: 0, wrote: 1, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    expect(paragraphTexts(editor)).toEqual([addedText]);
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.removedText).toBeUndefined();
    expect(record.addedText).toContain("Concurrent write marker MARK-AskB");
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);
    expect(describeAppliedChange(record, tEn)).toBe(
      "Add “Concurrent write marker MARK-AskB: This paragra…”",
    );
    expect(describeAppliedChange(record, tZh)).toBe(
      "添加“Concurrent write marker MARK-AskB: This paragra…”",
    );
  });

  test("replacing a whole Block with another Block under one proposal id describes it as Replace", async () => {
    const { editor, doc } = createEditor([{ id: "blk-old", text: "Old plain line." }]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const oldBlock = blocks.get(0);
      if (oldBlock instanceof Y.XmlElement) {
        setProposal(oldBlock, {
          id: "prop-rep",
          request: "req-rep",
          kind: "delete",
          target: targetHash("Old plain line."),
        });
      }
      const replacement = new Y.XmlElement("heading");
      replacement.setAttribute("level", "2");
      replacement.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-new");
      setProposal(replacement, {
        id: "prop-rep",
        request: "req-rep",
        kind: "insert",
        target: "",
      });
      const text = new Y.XmlText();
      text.insert(0, "New section heading", { [GENERATED_MARK]: {} });
      replacement.insert(0, [text]);
      blocks.insert(1, [replacement]);
      recordProposalRequest(doc, "req-rep", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-rep"]),
      { changed: 1, wrote: 0, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    expect(paragraphTexts(editor)).toEqual(["New section heading"]);
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.changed).toBe(1);
    expect(record.added).toBe(0);
    expect(record.namedAdded).toBe(false);
    expect(record.blockIds).toEqual(["blk-new"]);
    expect(record.removedText).toBe("Old plain line.");
    expect(record.addedText).toBe("New section heading");
    expect(describeAppliedChange(record, (key, params) => translate("en", key, params))).toBe(
      "Replace “Old plain line.” with “New section heading”",
    );
  });

  test("1-to-2 whole-block replacement under one proposal id keeps Replace wording and changed count", async () => {
    const { editor, doc } = createEditor([{ id: "blk-old", text: "Old plain line." }]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const oldBlock = blocks.get(0);
      if (oldBlock instanceof Y.XmlElement) {
        setProposal(oldBlock, {
          id: "prop-rep-2",
          request: "req-rep-2",
          kind: "delete",
          target: targetHash("Old plain line."),
        });
      }
      const heading = new Y.XmlElement("heading");
      heading.setAttribute("level", "2");
      heading.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-h2");
      setProposal(heading, { id: "prop-rep-2", request: "req-rep-2", kind: "insert", target: "" });
      const hText = new Y.XmlText();
      hText.insert(0, "New heading", { [GENERATED_MARK]: {} });
      heading.insert(0, [hText]);
      const body = new Y.XmlElement("paragraph");
      body.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-body");
      setProposal(body, { id: "prop-rep-2", request: "req-rep-2", kind: "insert", target: "" });
      const bText = new Y.XmlText();
      bText.insert(0, "New body.", { [GENERATED_MARK]: {} });
      body.insert(0, [bText]);
      blocks.insert(1, [heading, body]);
      recordProposalRequest(doc, "req-rep-2", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-rep-2"]),
      { changed: 1, wrote: 0, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.changed).toBe(1);
    expect(record.added).toBe(0);
    expect(record.blockIds).toEqual(["blk-h2", "blk-body"]);
    expect(record.removedText).toBe("Old plain line.");
    expect(record.addedText).toBe("New heading New body.");
    expect(describeAppliedChange(record, (key, params) => translate("en", key, params))).toBe(
      "Replace “Old plain line.” with “New heading New body.”",
    );
  });

  test("replacing a paragraph with a horizontal rule and paragraph keeps Replace wording and changed count", async () => {
    const { editor, doc } = createEditor([{ id: "blk-old", text: "Old plain line." }]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const oldBlock = blocks.get(0);
      if (oldBlock instanceof Y.XmlElement) {
        setProposal(oldBlock, {
          id: "prop-hr",
          request: "req-hr",
          kind: "delete",
          target: targetHash("Old plain line."),
        });
      }
      const rule = new Y.XmlElement("horizontalRule");
      rule.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-hr");
      setProposal(rule, { id: "prop-hr", request: "req-hr", kind: "insert", target: "" });
      const body = new Y.XmlElement("paragraph");
      body.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-after-hr");
      setProposal(body, { id: "prop-hr", request: "req-hr", kind: "insert", target: "" });
      const bText = new Y.XmlText();
      bText.insert(0, "After rule.", { [GENERATED_MARK]: {} });
      body.insert(0, [bText]);
      blocks.insert(1, [rule, body]);
      recordProposalRequest(doc, "req-hr", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-hr"]),
      { changed: 1, wrote: 0, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.changed).toBe(1);
    expect(record.added).toBe(0);
    expect(record.namedAdded).toBe(false);
    expect(record.blockIds).toEqual(["blk-hr", "blk-after-hr"]);
    expect(record.removedText).toBe("Old plain line.");
    expect(record.addedText).toBe("After rule.");
    expect(describeAppliedChange(record, (key, params) => translate("en", key, params))).toBe(
      "Replace “Old plain line.” with “After rule.”",
    );
  });

  test("replacing an empty starter heading with a new paragraph still describes it as Add", async () => {
    const { editor, doc } = createEditor([]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      blocks.delete(0, blocks.length);
      const added = new Y.XmlElement("paragraph");
      added.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-first");
      setProposal(added, {
        id: "prop-empty-h",
        request: "req-empty-h",
        kind: "insert",
        target: "",
      });
      const text = new Y.XmlText();
      text.insert(0, "First real line.", { [GENERATED_MARK]: {} });
      added.insert(0, [text]);
      const emptyHeading = new Y.XmlElement("heading");
      emptyHeading.setAttribute("level", "2");
      emptyHeading.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-empty-h");
      setProposal(emptyHeading, {
        id: "prop-empty-h",
        request: "req-empty-h",
        kind: "delete",
        target: "",
      });
      blocks.insert(0, [added, emptyHeading]);
      recordProposalRequest(doc, "req-empty-h", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-empty-h"]),
      { changed: 0, wrote: 1, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.changed).toBe(0);
    expect(record.added).toBe(1);
    expect(record.namedAdded).toBe(true);
    expect(record.removedText).toBeUndefined();
    expect(record.addedText).toBe("First real line.");
    expect(describeAppliedChange(record, (key, params) => translate("en", key, params))).toBe(
      "Add “First real line.”",
    );
  });

  test("replacing a paragraph with a paragraph followed by a horizontal rule keeps Replace wording and both block ids", async () => {
    const { editor, doc } = createEditor([{ id: "blk-old", text: "Old line before p+hr." }]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const oldBlock = blocks.get(0);
      if (oldBlock instanceof Y.XmlElement) {
        setProposal(oldBlock, {
          id: "prop-p-hr",
          request: "req-p-hr",
          kind: "delete",
          target: targetHash("Old line before p+hr."),
        });
      }
      const body = new Y.XmlElement("paragraph");
      body.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-p-kept");
      setProposal(body, { id: "prop-p-hr", request: "req-p-hr", kind: "insert", target: "" });
      const bText = new Y.XmlText();
      bText.insert(0, "Kept line.", { [GENERATED_MARK]: {} });
      body.insert(0, [bText]);
      const rule = new Y.XmlElement("horizontalRule");
      rule.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-hr-tail");
      setProposal(rule, { id: "prop-p-hr", request: "req-p-hr", kind: "insert", target: "" });
      blocks.insert(1, [body, rule]);
      recordProposalRequest(doc, "req-p-hr", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-p-hr"]),
      { changed: 1, wrote: 0, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.changed).toBe(1);
    expect(record.added).toBe(0);
    expect(record.namedAdded).toBe(false);
    expect(record.blockIds).toEqual(["blk-p-kept", "blk-hr-tail"]);
    expect(record.removedText).toBe("Old line before p+hr.");
    expect(record.addedText).toBe("Kept line.");
    expect(describeAppliedChange(record, (key, params) => translate("en", key, params))).toBe(
      "Replace “Old line before p+hr.” with “Kept line.”",
    );
  });

  test("non-contiguous block replacements under one proposal id never swallow untouched blocks between them", async () => {
    const { editor, doc } = createEditor([
      { id: "blk-old-1", text: "Old first." },
      { id: "blk-mid", text: "UNTOUCHED MIDDLE PARAGRAPH." },
      { id: "blk-old-3", text: "Old third." },
    ]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const old1 = blocks.get(0);
      const old3 = blocks.get(2);
      if (old1 instanceof Y.XmlElement) {
        setProposal(old1, {
          id: "prop-gap",
          request: "req-gap",
          kind: "delete",
          target: targetHash("Old first."),
        });
      }
      if (old3 instanceof Y.XmlElement) {
        setProposal(old3, {
          id: "prop-gap",
          request: "req-gap",
          kind: "delete",
          target: targetHash("Old third."),
        });
      }
      const new1 = new Y.XmlElement("paragraph");
      new1.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-new-1");
      setProposal(new1, { id: "prop-gap", request: "req-gap", kind: "insert", target: "" });
      const t1 = new Y.XmlText();
      t1.insert(0, "New first.", { [GENERATED_MARK]: {} });
      new1.insert(0, [t1]);
      const new3 = new Y.XmlElement("paragraph");
      new3.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-new-3");
      setProposal(new3, { id: "prop-gap", request: "req-gap", kind: "insert", target: "" });
      const t3 = new Y.XmlText();
      t3.insert(0, "New third.", { [GENERATED_MARK]: {} });
      new3.insert(0, [t3]);
      blocks.insert(1, [new1]);
      blocks.insert(4, [new3]);
      recordProposalRequest(doc, "req-gap", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-gap"]),
      { changed: 2, wrote: 0, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.changed).toBe(2);
    expect(record.added).toBe(0);
    expect(record.blockIds).toEqual(["blk-new-1", "blk-new-3"]);
    expect(record.addedText).not.toContain("UNTOUCHED MIDDLE PARAGRAPH.");
    expect(record.removedText).toBe("Old first. Old third.");
    expect(record.addedText).toBe("New first. New third.");
  });

  test("adding a column to an existing table under one proposal id never swallows untouched cells or counts as a new table", async () => {
    const { editor, doc } = createEditor([]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const makeCell = (id: string, value: string, inserted: boolean) => {
      const cell = new Y.XmlElement("tableCell");
      if (inserted) {
        setProposal(cell, { id: "prop-col", request: "req-col", kind: "insert", target: "" });
      }
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      const t = new Y.XmlText();
      t.insert(0, value, inserted ? { [GENERATED_MARK]: {} } : {});
      p.insert(0, [t]);
      cell.insert(0, [p]);
      return cell;
    };
    doc.transact(() => {
      blocks.delete(0, blocks.length);
      const table = new Y.XmlElement("table");
      table.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-table");
      for (const [r, [c1, c2, c3]] of (
        [
          ["R0C1", "R0C2", "NewColR0"],
          ["R1C1", "R1C2", "NewColR1"],
          ["R2C1", "R2C2", "NewColR2"],
        ] as const
      ).entries()) {
        const row = new Y.XmlElement("tableRow");
        row.insert(0, [
          makeCell(`c-${r}-1`, c1, false),
          makeCell(`c-${r}-2`, c2, false),
          makeCell(`c-${r}-3`, c3, true),
        ]);
        table.insert(r, [row]);
      }
      blocks.insert(0, [table]);
      recordProposalRequest(doc, "req-col", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-col"]),
      { changed: 0, wrote: 3, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.tables).toBe(0);
    expect(record.addedText).toBeUndefined();
    expect(record.blockIds).toEqual(["blk-table"]);
    const line = appliedLineIn(editor.state);
    expect(line?.kind).toBe("applied");
    if (line?.kind === "applied") {
      expect(line.blocks.tables).toBe(0);
      expect(line.blocks.paragraphs).toBe(3);
    }
  });

  test("adding multiple blocks to a blank Note records every inserted block id", async () => {
    const { editor, doc } = createEditor([{ id: "blk-empty", text: "" }]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const starter = blocks.get(0);
      if (starter instanceof Y.XmlElement) {
        setProposal(starter, {
          id: "prop-multi-add",
          request: "req-multi-add",
          kind: "delete",
          target: targetHash(""),
        });
      }
      const h2 = new Y.XmlElement("heading");
      h2.setAttribute("level", "2");
      h2.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-h2");
      setProposal(h2, {
        id: "prop-multi-add",
        request: "req-multi-add",
        kind: "insert",
        target: "",
      });
      const hText = new Y.XmlText();
      hText.insert(0, "Section title", { [GENERATED_MARK]: {} });
      h2.insert(0, [hText]);
      const body = new Y.XmlElement("paragraph");
      body.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-body");
      setProposal(body, {
        id: "prop-multi-add",
        request: "req-multi-add",
        kind: "insert",
        target: "",
      });
      const bText = new Y.XmlText();
      bText.insert(0, "Section body.", { [GENERATED_MARK]: {} });
      body.insert(0, [bText]);
      blocks.insert(1, [h2, body]);
      recordProposalRequest(doc, "req-multi-add", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-20T03:00:00.000Z",
        requested: "edit",
      });
    });

    const outcome = applyArrived(
      editor,
      "mind-1",
      new Set(["req-multi-add"]),
      { changed: 0, wrote: 2, tables: 0 },
      { holds: false },
    );
    expect(outcome).toBe("applied");
    await Promise.resolve();
    const record = appliedChangeRecordOf(doc);
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.added).toBe(2);
    expect(record.changed).toBe(0);
    expect(record.blockIds).toEqual(["blk-h2", "blk-body"]);
  });
});
