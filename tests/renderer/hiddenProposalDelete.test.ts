/**
 * Exhaustive unit table for zero-width hidden Proposal editing:
 * - `.change-rewritten` (collapsed and original shown, English and Chinese)
 * - `.change-hidden` (removed block in a rewritten section, collapsed and original shown)
 * - `.proposal-applying` (inline struck words at start/middle/end and removed blocks)
 * - Containers & Rule 4 boundaries (first paragraph, heading, list items, table cells, hr, incompatible block proposals)
 * - Single-paragraph vs multi-paragraph selections, IME composition, `beforeinput` variants, and `filterTransaction`
 *
 * Every case verifies: visible text, hidden text kept intact, Accept, Refuse, and 1 Undo back to start.
 */
import type { Editor } from "@tiptap/core";
import { macBaseKeymap } from "@tiptap/pm/commands";
import { Fragment, Slice } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { findMatches } from "../../src/renderer/src/editor/findInMindMatch";
import { replaceMatches } from "../../src/renderer/src/editor/findInMindReplace";
import {
  applyTargetRangeDelete,
  visibleDeleteKeyDir,
} from "../../src/renderer/src/editor/hiddenProposalBeforeInput";
import {
  ProposalReview,
  proposalReviewKey,
  proposalsIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import {
  hiddenProposalRanges,
  ProposalRewrites,
  proposalOriginalAt,
  proposalRewritesKey,
} from "../../src/renderer/src/editor/proposalRewrites";
import { markKeyOf } from "../../src/shared/markKeys";
import { NODE_CHARACTER, recordedTarget } from "../../src/shared/proposals";
import { boundEditorTo, typeText } from "../helpers/editor";

const REQ = "req-1";

function makeParagraph(
  id: string,
  segments: readonly { text: string; kind?: "delete" | "insert"; id?: string; request?: string }[],
  blockProp?: { kind: "insert" | "delete"; id: string; request?: string },
): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (blockProp) {
    const target = segments.map((s) => s.text).join("");
    setProposal(
      p,
      blockProposal(
        { id: blockProp.id, request: blockProp.request ?? REQ },
        blockProp.kind,
        blockProp.kind === "delete" ? target : "",
      ),
    );
  }
  const t = new Y.XmlText();
  let off = 0;
  for (const seg of segments) {
    const ref = { id: seg.id ?? "chg-1", request: seg.request ?? REQ };
    const attrs: Record<string, unknown> =
      seg.kind === "delete"
        ? { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref }
        : seg.kind === "insert"
          ? { [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref, [GENERATED_MARK]: {} }
          : {};
    t.insert(off, seg.text, attrs);
    off += seg.text.length;
  }
  p.insert(0, [t]);
  return p;
}

function makeHeading(
  id: string,
  level: number,
  segments: readonly { text: string; kind?: "delete" | "insert"; id?: string }[],
): Y.XmlElement {
  const h = new Y.XmlElement("heading");
  h.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  h.setAttribute("level", String(level));
  const t = new Y.XmlText();
  let off = 0;
  for (const seg of segments) {
    const ref = { id: seg.id ?? "chg-h", request: REQ };
    const attrs: Record<string, unknown> =
      seg.kind === "delete"
        ? { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref }
        : seg.kind === "insert"
          ? { [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref, [GENERATED_MARK]: {} }
          : {};
    t.insert(off, seg.text, attrs);
    off += seg.text.length;
  }
  h.insert(0, [t]);
  return h;
}

function openFixture(
  build: (blocks: Y.XmlFragment) => void,
  opts?: { applying?: boolean; showOriginalAt?: number },
): { doc: Y.Doc; editor: Editor } {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => build(blocks), "seed");
  const editor = boundEditorTo(doc, [ProposalReview, ProposalRewrites]);
  if (opts?.applying) {
    editor.view.dispatch(editor.state.tr.setMeta(proposalReviewKey, { applying: new Set([REQ]) }));
  }
  if (opts?.showOriginalAt !== undefined) {
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, opts.showOriginalAt)),
    );
    const orig = proposalOriginalAt(editor.state);
    if (!orig) throw new Error("Expected rewritten original to toggle");
    editor.view.dispatch(editor.state.tr.setMeta(proposalRewritesKey, { toggle: orig.key }));
  }
  yUndoPluginKey.getState(editor.state)?.undoManager.clear();
  return { doc, editor };
}

function visibleText(editor: Editor): string {
  const hidden = hiddenProposalRanges(editor.state);
  const lines: string[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (hidden.some((h) => h.kind === "block" && pos >= h.from && pos < h.to)) return false;
    if (!node.isTextblock) return true;
    const start = pos + 1;
    let line = "";
    node.forEach((child, off) => {
      const from = start + off;
      const to = from + child.nodeSize;
      if (hidden.some((h) => h.kind === "inline" && from >= h.from && to <= h.to)) return;
      if (child.isText) line += child.text ?? "";
    });
    lines.push(line);
    return false;
  });
  return lines.join("\n");
}

function allText(editor: Editor): string {
  const lines: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isTextblock) {
      lines.push(node.textContent);
      return false;
    }
    return true;
  });
  return lines.join("\n");
}

function hiddenTextParts(editor: Editor): string[] {
  const hidden = hiddenProposalRanges(editor.state);
  return hidden.map((h) => editor.state.doc.textBetween(h.from, h.to, "\n"));
}

function setPos(editor: Editor, from: number, to = from): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

function findBlock(editor: Editor, index: number): { pos: number; start: number; end: number } {
  const blocks: { pos: number; start: number; end: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock) {
      blocks.push({ pos, start: pos + 1, end: pos + node.nodeSize - 1 });
      return false;
    }
    return true;
  });
  const ref = blocks[index];
  if (!ref) throw new Error(`No textblock at index ${index}`);
  return ref;
}

function pressKey(
  editor: Editor,
  key: string,
  mods: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {},
): boolean {
  let prevented = false;
  const event = {
    type: "keydown",
    key,
    keyCode: key === "Backspace" ? 8 : key === "Delete" ? 46 : key === "Enter" ? 13 : 0,
    isComposing: false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    metaKey: mods.metaKey ?? false,
    shiftKey: mods.shiftKey ?? false,
    preventDefault() {
      prevented = true;
    },
    getModifierState: () => false,
  };
  const handled = editor.state.plugins.some((p) =>
    p.props.handleKeyDown?.call(p, editor.view, event as never),
  );
  if (!handled && !prevented) {
    const { selection } = editor.state;
    if (key === "Backspace" || key === "Delete") {
      if (!selection.empty) {
        editor.view.dispatch(editor.state.tr.delete(selection.from, selection.to));
      } else if (key === "Backspace" && selection.from > 1) {
        editor.view.dispatch(editor.state.tr.delete(selection.from - 1, selection.from));
      } else if (key === "Delete" && selection.from < editor.state.doc.content.size - 1) {
        editor.view.dispatch(editor.state.tr.delete(selection.from, selection.from + 1));
      }
    } else if (key === "Enter") {
      editor.view.dispatch(editor.state.tr.split(selection.from));
    }
  }
  return handled;
}

function fireBeforeInput(editor: Editor, inputType: string, data: string | null = null): boolean {
  let prevented = false;
  const event = {
    type: "beforeinput",
    inputType,
    data,
    preventDefault() {
      prevented = true;
    },
  };
  const handled = editor.state.plugins.some((p) =>
    p.props.handleDOMEvents?.beforeinput?.call(p, editor.view, event as unknown as InputEvent),
  );
  return handled || prevented;
}

function runIme(editor: Editor, updates: readonly string[]): void {
  const view = {
    get state() {
      return editor.state;
    },
    dispatch: (tr: Transaction) => editor.view.dispatch(tr),
    composing: false,
    dom: { ownerDocument: { getSelection: () => null }, contains: () => false },
  } as unknown as EditorView;
  for (const p of editor.state.plugins) {
    p.props.handleDOMEvents?.compositionstart?.call(p, view, {} as CompositionEvent);
  }
  let shown = "";
  for (const u of updates) {
    const to = editor.state.selection.from;
    editor.view.dispatch(
      editor.state.tr.insertText(u, to - shown.length, to).setMeta("composition", 1),
    );
    shown = u;
  }
  for (const p of editor.state.plugins) {
    p.props.handleDOMEvents?.compositionend?.call(p, editor.view, {
      data: shown,
    } as CompositionEvent);
  }
}

function undoOnce(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.undo();
}

interface TableCase {
  name: string;
  build: (blocks: Y.XmlFragment) => void;
  opts?: { applying?: boolean; showOriginalAt?: number };
  act: (editor: Editor) => void;
  visible: string;
  hidden?: readonly string[];
  accepted: string;
  rejected: string;
  expectUndo?: boolean;
}

function runTableCase(tc: TableCase): void {
  // Run 1: check visible, hidden, and 1 Undo back to start.
  {
    const { editor } = openFixture(tc.build, tc.opts);
    const startAll = allText(editor);
    const startVisible = visibleText(editor);
    const startProposals = proposalsIn(editor.state.doc).length;
    tc.act(editor);
    expect(visibleText(editor), `${tc.name} [visible]`).toBe(tc.visible);
    if (tc.hidden !== undefined) {
      expect(hiddenTextParts(editor), `${tc.name} [hidden]`).toEqual(tc.hidden);
    }
    if (tc.expectUndo !== false) {
      undoOnce(editor);
      expect(allText(editor), `${tc.name} [1 undo all]`).toBe(startAll);
      expect(visibleText(editor), `${tc.name} [1 undo visible]`).toBe(startVisible);
      expect(proposalsIn(editor.state.doc).length, `${tc.name} [1 undo proposals]`).toBe(
        startProposals,
      );
    }
  }
  // Run 2: Accept produces expected text and leaves 0 pending Proposals.
  {
    const { editor } = openFixture(tc.build, tc.opts);
    tc.act(editor);
    if (tc.opts?.applying) {
      editor.view.dispatch(editor.state.tr.setMeta(proposalReviewKey, { applying: new Set() }));
    }
    resolveInEditor(editor, "all", "accept");
    expect(allText(editor), `${tc.name} [accept]`).toBe(tc.accepted);
    expect(proposalsIn(editor.state.doc), `${tc.name} [accept pending]`).toEqual([]);
  }
  // Run 3: Refuse restores expected text and leaves 0 pending Proposals.
  {
    const { editor } = openFixture(tc.build, tc.opts);
    tc.act(editor);
    if (tc.opts?.applying) {
      editor.view.dispatch(editor.state.tr.setMeta(proposalReviewKey, { applying: new Set() }));
    }
    resolveInEditor(editor, "all", "reject");
    expect(allText(editor), `${tc.name} [refuse]`).toBe(tc.rejected);
    expect(proposalsIn(editor.state.doc), `${tc.name} [refuse pending]`).toEqual([]);
  }
}

describe("hidden Proposal zero-width editing table", () => {
  const buildRewrittenEn = (blocks: Y.XmlFragment) => {
    blocks.insert(0, [
      makeParagraph("p1", [{ text: "First line." }]),
      makeParagraph("p2", [
        { text: "Old original words.", kind: "delete" },
        { text: "New replacement words.", kind: "insert" },
      ]),
      makeParagraph("p3", [{ text: "Last line." }]),
    ]);
  };

  const buildRewrittenZh = (blocks: Y.XmlFragment) => {
    blocks.insert(0, [
      makeParagraph("p1", [{ text: "第一段保持不变。" }]),
      makeParagraph("p2", [
        { text: "疏浚，发现7：检查用了10天。", kind: "delete" },
        { text: "建议修订：调整了靠泊顺序。", kind: "insert" },
      ]),
      makeParagraph("p3", [{ text: "第三段保持不变。" }]),
    ]);
  };

  const rewrittenCases: TableCase[] = [
    {
      name: "rewritten(en, collapsed): Backspace at visual start joins with previous paragraph, keeping hidden original",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        pressKey(ed, "Backspace");
      },
      visible: "First line.Old original words.New replacement words.\nLast line.",
      accepted: "First line.New replacement words.\nLast line.",
      rejected: "First line.Old original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): Ctrl+H at visual start joins with previous paragraph on macOS",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        vi.stubGlobal("navigator", { platform: "MacIntel" });
        try {
          pressKey(ed, "h", { ctrlKey: true });
        } finally {
          vi.unstubAllGlobals();
        }
      },
      visible: "First line.Old original words.New replacement words.\nLast line.",
      accepted: "First line.New replacement words.\nLast line.",
      rejected: "First line.Old original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): beforeinput deleteWordBackward at visual start joins with previous paragraph",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        expect(fireBeforeInput(ed, "deleteWordBackward")).toBe(true);
      },
      visible: "First line.Old original words.New replacement words.\nLast line.",
      accepted: "First line.New replacement words.\nLast line.",
      rejected: "First line.Old original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): beforeinput deleteSoftLineBackward at visual start does nothing",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        expect(fireBeforeInput(ed, "deleteSoftLineBackward")).toBe(true);
      },
      visible: "First line.\nNew replacement words.\nLast line.",
      hidden: ["Old original words."],
      accepted: "First line.\nNew replacement words.\nLast line.",
      rejected: "First line.\nOld original words.\nLast line.",
      expectUndo: false,
    },
    {
      name: "rewritten(en, collapsed): beforeinput deleteSoftLineBackward at end deletes only visible text, keeping hidden original",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.end);
        expect(fireBeforeInput(ed, "deleteSoftLineBackward")).toBe(true);
      },
      visible: "First line.\nOld original words.\nLast line.",
      accepted: "First line.\n\nLast line.",
      rejected: "First line.\nOld original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): beforeinput deleteWordBackward in middle deletes only visible word",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.New ".length);
        expect(fireBeforeInput(ed, "deleteWordBackward")).toBe(true);
      },
      visible: "First line.\nreplacement words.\nLast line.",
      hidden: ["Old original words."],
      accepted: "First line.\nreplacement words.\nLast line.",
      rejected: "First line.\nOld original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): Delete at end of paragraph before joins rewritten paragraph cleanly",
      build: buildRewrittenEn,
      act: (ed) => {
        const p1 = findBlock(ed, 0);
        setPos(ed, p1.end);
        pressKey(ed, "Delete");
      },
      visible: "First line.Old original words.New replacement words.\nLast line.",
      accepted: "First line.New replacement words.\nLast line.",
      rejected: "First line.Old original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): Backspace at start of paragraph after joins into rewritten paragraph cleanly",
      build: buildRewrittenEn,
      act: (ed) => {
        const p3 = findBlock(ed, 2);
        setPos(ed, p3.start);
        pressKey(ed, "Backspace");
      },
      visible: "First line.\nOld original words.New replacement words.Last line.",
      accepted: "First line.\nNew replacement words.Last line.",
      rejected: "First line.\nOld original words.Last line.",
    },
    {
      name: "rewritten(en, collapsed): Delete at end of rewritten paragraph joins paragraph after cleanly",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.end);
        pressKey(ed, "Delete");
      },
      visible: "First line.\nOld original words.New replacement words.Last line.",
      accepted: "First line.\nNew replacement words.Last line.",
      rejected: "First line.\nOld original words.Last line.",
    },
    {
      name: "rewritten(en, collapsed): Enter at visual start inserts empty paragraph before, keeping hidden + visible together",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        pressKey(ed, "Enter");
      },
      visible: "First line.\n\nNew replacement words.\nLast line.",
      hidden: ["Old original words."],
      accepted: "First line.\n\nNew replacement words.\nLast line.",
      rejected: "First line.\n\nOld original words.\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): Typing at doc start (h.from) lands in visible text after hidden original",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start);
        typeText(ed, "X");
      },
      visible: "First line.\nOld original words.XNew replacement words.\nLast line.",
      accepted: "First line.\nXNew replacement words.\nLast line.",
      rejected: "First line.\nOld original words.X\nLast line.",
    },
    {
      name: "rewritten(en, collapsed): IME composition at visual start lands in visible text without touching hidden original",
      build: buildRewrittenEn,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        runIme(ed, ["N", "NI", "你好"]);
      },
      visible: "First line.\nOld original words.你好New replacement words.\nLast line.",
      accepted: "First line.\n你好New replacement words.\nLast line.",
      rejected: "First line.\nOld original words.你好\nLast line.",
    },
    {
      name: "rewritten(zh, collapsed): Backspace at visual start keeps entire hidden Chinese original intact",
      build: buildRewrittenZh,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "疏浚，发现7：检查用了10天。".length);
        pressKey(ed, "Backspace");
      },
      visible:
        "第一段保持不变。疏浚，发现7：检查用了10天。建议修订：调整了靠泊顺序。\n第三段保持不变。",
      accepted: "第一段保持不变。建议修订：调整了靠泊顺序。\n第三段保持不变。",
      rejected: "第一段保持不变。疏浚，发现7：检查用了10天。\n第三段保持不变。",
    },
    {
      name: "rewritten(zh, collapsed): beforeinput deleteContentBackward/deleteWordBackward/deleteSoftLineBackward",
      build: buildRewrittenZh,
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "疏浚，发现7：检查用了10天。".length);
        expect(fireBeforeInput(ed, "deleteContentBackward")).toBe(true);
      },
      visible:
        "第一段保持不变。疏浚，发现7：检查用了10天。建议修订：调整了靠泊顺序。\n第三段保持不变。",
      accepted: "第一段保持不变。建议修订：调整了靠泊顺序。\n第三段保持不变。",
      rejected: "第一段保持不变。疏浚，发现7：检查用了10天。\n第三段保持不变。",
    },
    {
      name: "rewritten(en, original SHOWN): Backspace at end of shown original deletes one char of original normally",
      build: buildRewrittenEn,
      opts: { showOriginalAt: 15 },
      act: (ed) => {
        const p2 = findBlock(ed, 1);
        setPos(ed, p2.start + "Old original words.".length);
        pressKey(ed, "Backspace");
      },
      visible: "First line.\nOld original wordsNew replacement words.\nLast line.",
      hidden: [],
      accepted: "First line.\nNew replacement words.\nLast line.",
      rejected: "First line.\nOld original words\nLast line.",
    },
  ];

  for (const tc of rewrittenCases) {
    // protects=collapsed rewritten paragraphs treat hidden originals as zero-width for every deleting key, beforeinput, Enter, typing, and IME, while expanded originals behave normally; fails_when=hidden original text is deleted or Accept/Refuse/1-Undo breaks
    it(tc.name, () => runTableCase(tc));
  }

  it("keeps a rewritten original when the macOS keymap joins at its visible start", () => {
    const oldText = "Old original words.";
    const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
    const { editor } = openFixture((blocks) => {
      const changed = new Y.XmlElement("paragraph");
      changed.setAttribute(BLOCK_ID_ATTRIBUTE, "changed");
      const text = new Y.XmlText();
      text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      text.insert(oldText.length, "New replacement words.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
      changed.insert(0, [text]);
      blocks.insert(0, [makeParagraph("before", [{ text: "Before." }]), changed]);
    });
    const block = findBlock(editor, 1);
    setPos(editor, block.start + oldText.length);
    const view = {
      state: editor.state,
      dispatch: (tr: Transaction) => editor.view.dispatch(tr),
      endOfTextblock: () => true,
    } as unknown as EditorView;
    expect(macBaseKeymap["Alt-Backspace"]?.(view.state, view.dispatch, view)).toBe(true);
    expect(allText(editor)).toContain(oldText);
    expect(editor.state.doc.childCount).toBe(1);
  });

  it("leaves the current change's Reject shortcut to the change card", () => {
    const oldText = "Old original words.";
    const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
    const { editor } = openFixture((blocks) => {
      const changed = new Y.XmlElement("paragraph");
      changed.setAttribute(BLOCK_ID_ATTRIBUTE, "changed");
      const text = new Y.XmlText();
      text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      text.insert(oldText.length, "New replacement words.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
      changed.insert(0, [text]);
      blocks.insert(0, [makeParagraph("before", [{ text: "Before." }]), changed]);
    });
    const block = findBlock(editor, 1);
    setPos(editor, block.start + oldText.length);
    const plugin = editor.state.plugins.find((p) =>
      (p as unknown as { key: string }).key.startsWith("hiddenProposalEdit$"),
    );
    if (!plugin?.props.handleKeyDown) throw new Error("The hidden Proposal handler is missing.");
    const event = {
      key: "Backspace",
      keyCode: 8,
      isComposing: false,
      altKey: false,
      shiftKey: false,
      ctrlKey: process.platform !== "darwin",
      metaKey: process.platform === "darwin",
      preventDefault() {
        throw new Error("The change shortcut was taken by the editor.");
      },
    };
    expect(
      plugin.props.handleKeyDown.call(plugin, editor.view, event as unknown as KeyboardEvent),
    ).toBe(false);
    expect(allText(editor)).toContain(oldText);
  });

  it("maps modified edge-deletion keys only at visible edges and leaves shortcuts alone", () => {
    const oldText = "Old original words.";
    const shown = "New replacement words.";
    const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
    const keyEvent = (
      key: string,
      mods: {
        altKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
        shiftKey?: boolean;
        code?: string;
      } = {},
    ) =>
      ({
        key,
        code: mods.code ?? "",
        altKey: mods.altKey ?? false,
        ctrlKey: mods.ctrlKey ?? false,
        metaKey: mods.metaKey ?? false,
        shiftKey: mods.shiftKey ?? false,
      }) as KeyboardEvent;

    for (const oldSide of ["before", "after"] as const) {
      const { editor } = openFixture((blocks) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
        const text = new Y.XmlText();
        const oldAt = oldSide === "before" ? 0 : shown.length;
        const shownAt = oldSide === "before" ? oldText.length : 0;
        text.insert(0, oldSide === "before" ? oldText + shown : shown + oldText);
        text.format(oldAt, oldText.length, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
        text.format(shownAt, shown.length, {
          [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
          [GENERATED_MARK]: {},
        });
        paragraph.insert(0, [text]);
        blocks.insert(0, [paragraph]);
      });
      const hidden = hiddenProposalRanges(editor.state);
      const block = findBlock(editor, 0);
      const shownStart = block.start + (oldSide === "before" ? oldText.length : 0);

      setPos(editor, shownStart);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Backspace", { altKey: true }), true),
      ).toBe(-1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Backspace", { altKey: true }), false),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Backspace", { metaKey: true }), true),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Backspace", { ctrlKey: true }), false),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(
          editor.state,
          hidden,
          keyEvent("Backspace", { metaKey: true, shiftKey: true }),
          true,
        ),
      ).toBeNull();

      setPos(editor, shownStart + shown.length);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { altKey: true }), true),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { metaKey: true }), true),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(
          editor.state,
          hidden,
          keyEvent("Backspace", { ctrlKey: true, altKey: true }),
          true,
        ),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(
          editor.state,
          hidden,
          keyEvent("∂", { altKey: true, code: "KeyD" }),
          true,
        ),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("d", { ctrlKey: true }), true),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("d", { ctrlKey: true }), false),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { ctrlKey: true }), false),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { metaKey: true }), false),
      ).toBeNull();

      setPos(editor, shownStart + "New ".length);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Backspace", { altKey: true }), true),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { altKey: true }), true),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { metaKey: true }), true),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("Delete", { ctrlKey: true }), false),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(
          editor.state,
          hidden,
          keyEvent("∂", { altKey: true, code: "KeyD" }),
          true,
        ),
      ).toBeNull();
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("d", { ctrlKey: true }), true),
      ).toBe(1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("h", { ctrlKey: true }), true),
      ).toBe(-1);
      expect(
        visibleDeleteKeyDir(editor.state, hidden, keyEvent("h", { ctrlKey: true }), false),
      ).toBeNull();
    }
  });

  it("leaves Ctrl+H untouched on non-macOS systems beside a rewritten paragraph", () => {
    const { editor } = openFixture(buildRewrittenEn);
    const p2 = findBlock(editor, 1);
    setPos(editor, p2.start + "Old original words.".length);
    const before = editor.getJSON();
    vi.stubGlobal("navigator", { platform: "Win32" });
    try {
      expect(pressKey(editor, "h", { ctrlKey: true })).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(editor.getJSON()).toEqual(before);
  });

  it("skips a hidden deleted picture right before a rewritten paragraph and joins the nearest shown paragraph", () => {
    const oldHeading = "Old section";
    const newHeading = "New section";
    const oldBody = "Old body.";
    const newBody = "New body.";
    const { editor } = openFixture((blocks) => {
      const heading = makeHeading("h1", 2, [
        { text: oldHeading, kind: "delete", id: "chg-h" },
        { text: newHeading, kind: "insert", id: "chg-h" },
      ]);
      const hiddenPicture = new Y.XmlElement("picture");
      hiddenPicture.setAttribute(BLOCK_ID_ATTRIBUTE, "hidden-pic");
      hiddenPicture.setAttribute("src", "data:image/png;base64,AA==");
      hiddenPicture.setAttribute("alt", "Hidden picture");
      setProposal(
        hiddenPicture,
        blockProposal({ id: "chg-pic", request: REQ }, "delete", NODE_CHARACTER),
      );
      const rewritten = makeParagraph("rw-after-pic", [
        { text: oldBody, kind: "delete", id: "chg-p" },
        { text: newBody, kind: "insert", id: "chg-p" },
      ]);
      blocks.insert(0, [heading, hiddenPicture, rewritten]);
    });
    const before = editor.getJSON();
    const block = findBlock(editor, 1);
    setPos(editor, block.start + oldBody.length);
    expect(pressKey(editor, "Backspace")).toBe(true);
    expect(allText(editor)).toBe(`${oldHeading}${newHeading}${oldBody}${newBody}`);
    expect(JSON.stringify(editor.getJSON())).toContain('"id":"hidden-pic"');
    undoOnce(editor);
    expect(editor.getJSON()).toEqual(before);
  });

  describe("code Block join preservation across hidden Blocks and beside plain paragraphs", () => {
    const makeCodeBlock = (id: string, text: string) => {
      const code = new Y.XmlElement("codeBlock");
      code.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      const t = new Y.XmlText();
      t.insert(0, text);
      code.insert(0, [t]);
      return code;
    };

    const makeHiddenPicture = () => {
      const pic = new Y.XmlElement("picture");
      pic.setAttribute(BLOCK_ID_ATTRIBUTE, "hidden-pic");
      pic.setAttribute("src", "data:image/png;base64,AA==");
      pic.setAttribute("alt", "Hidden picture");
      setProposal(pic, blockProposal({ id: "chg-pic", request: REQ }, "delete", NODE_CHARACTER));
      return pic;
    };

    const makeHiddenRemovedParagraph = () => {
      const removed = makeParagraph("hidden-removed", [{ text: "Removed paragraph." }]);
      setProposal(
        removed,
        blockProposal({ id: "chg-rem", request: REQ }, "delete", "Removed paragraph."),
      );
      return removed;
    };

    const makeFoldedSectionHeading = () =>
      makeHeading("h-sec", 2, [
        { text: "Old heading", kind: "delete", id: "chg-h" },
        { text: "New heading", kind: "insert", id: "chg-h" },
      ]);

    for (const between of ["picture", "paragraph"] as const) {
      for (const action of ["Backspace", "Delete"] as const) {
        it(`keeps boundary when code Block is target and rewritten paragraph is source across a hidden ${between} (${action})`, () => {
          const build = (blocks: Y.XmlFragment) => {
            const rewritten = makeParagraph("rw", [
              { text: "OLD", kind: "delete", id: "chg-rw" },
              { text: "NEW", kind: "insert", id: "chg-rw" },
            ]);
            blocks.insert(0, [
              makeFoldedSectionHeading(),
              makeCodeBlock("code-1", "code"),
              between === "picture" ? makeHiddenPicture() : makeHiddenRemovedParagraph(),
              rewritten,
            ]);
          };
          const { editor } = openFixture(build);
          const before = editor.getJSON();
          const beforeText = allText(editor);
          const code = findBlock(editor, 1);
          const rw = findBlock(editor, between === "picture" ? 2 : 3);
          if (action === "Backspace") setPos(editor, rw.start + "OLD".length);
          else setPos(editor, code.end);

          expect(pressKey(editor, action)).toBe(true);
          expect(allText(editor)).toBe(beforeText);
          expect(editor.getJSON()).toEqual(before);
          expect(proposalsIn(editor.state.doc).some((p) => p.id === "chg-rw")).toBe(true);

          // Accept and Refuse both still work cleanly.
          resolveInEditor(editor, "all", "accept");
          expect(allText(editor)).toBe("New heading\ncode\nNEW");
          undoOnce(editor);
          expect(editor.getJSON()).toEqual(before);
          resolveInEditor(editor, "all", "reject");
          expect(allText(editor)).toBe(
            between === "picture"
              ? "Old heading\ncode\nOLD"
              : "Old heading\ncode\nRemoved paragraph.\nOLD",
          );
          undoOnce(editor);
          expect(editor.getJSON()).toEqual(before);
        });

        it(`joins code Block as source into rewritten paragraph across a hidden ${between} while preserving marks (${action})`, () => {
          const build = (blocks: Y.XmlFragment) => {
            const rewritten = makeParagraph("rw", [
              { text: "OLD", kind: "delete", id: "chg-rw" },
              { text: "NEW", kind: "insert", id: "chg-rw" },
            ]);
            blocks.insert(0, [
              makeFoldedSectionHeading(),
              rewritten,
              between === "picture" ? makeHiddenPicture() : makeHiddenRemovedParagraph(),
              makeCodeBlock("code-1", "code"),
            ]);
          };
          const { editor } = openFixture(build);
          const before = editor.getJSON();
          const rw = findBlock(editor, 1);
          const code = findBlock(editor, between === "picture" ? 2 : 3);
          if (action === "Delete") setPos(editor, rw.end);
          else setPos(editor, code.start);

          expect(pressKey(editor, action)).toBe(true);
          expect(allText(editor)).toBe(
            between === "picture"
              ? "Old headingNew heading\nOLDNEWcode"
              : "Old headingNew heading\nOLDNEWcode\nRemoved paragraph.",
          );
          expect(proposalsIn(editor.state.doc).some((p) => p.id === "chg-rw")).toBe(true);
          const afterJoin = editor.getJSON();

          // One Undo restores the code Block and everything else.
          undoOnce(editor);
          expect(editor.getJSON()).toEqual(before);

          // Re-run and verify Accept & Refuse both keep the joined "code" and resolve OLD/NEW.
          const { editor: edAccept } = openFixture(build);
          const rwA = findBlock(edAccept, 1);
          const codeA = findBlock(edAccept, between === "picture" ? 2 : 3);
          setPos(edAccept, action === "Delete" ? rwA.end : codeA.start);
          pressKey(edAccept, action);
          expect(edAccept.getJSON()).toEqual(afterJoin);
          resolveInEditor(edAccept, "all", "accept");
          expect(allText(edAccept)).toBe("New heading\nNEWcode");

          const { editor: edReject } = openFixture(build);
          const rwR = findBlock(edReject, 1);
          const codeR = findBlock(edReject, between === "picture" ? 2 : 3);
          setPos(edReject, action === "Delete" ? rwR.end : codeR.start);
          pressKey(edReject, action);
          resolveInEditor(edReject, "all", "reject");
          expect(allText(edReject)).toBe(
            between === "picture"
              ? "Old heading\nOLDcode"
              : "Old heading\nOLDcode\nRemoved paragraph.",
          );
        });
      }
    }

    it("still lets a plain paragraph with no waiting change join a code Block beside it", () => {
      const { editor } = openFixture((blocks) => {
        blocks.insert(0, [
          makeCodeBlock("code-1", "code"),
          makeParagraph("plain-after", [{ text: "plain" }]),
        ]);
      });
      const plain = findBlock(editor, 1);
      setPos(editor, plain.start);
      // Plain paragraph right after codeBlock joins into codeBlock just as on main.
      expect(pressKey(editor, "Backspace")).toBe(true);
      expect(allText(editor)).toBe("codeplain");
      // Across a hidden picture, a plain paragraph with no waiting change still joins into codeBlock.
      const { editor: across } = openFixture((blocks) => {
        blocks.insert(0, [
          makeFoldedSectionHeading(),
          makeCodeBlock("code-1", "code"),
          makeHiddenPicture(),
          makeParagraph("plain-after", [{ text: "plain" }]),
        ]);
      });
      const before = across.getJSON();
      const plainAcross = findBlock(across, 2);
      setPos(across, plainAcross.start);
      expect(pressKey(across, "Backspace")).toBe(true);
      expect(allText(across)).toBe("Old headingNew heading\ncodeplain");
      undoOnce(across);
      expect(across.getJSON()).toEqual(before);
    });
  });

  const checkMappedBoundary = (
    dir: -1 | 1,
    unit: "word" | "line",
    edge: "start" | "end",
    oldSide: "before" | "after",
  ) => {
    const oldText = "Old original words.";
    const shown = "New replacement words.";
    const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
    const { editor } = openFixture((blocks) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
      const text = new Y.XmlText();
      const oldAt = oldSide === "before" ? 0 : shown.length;
      const shownAt = oldSide === "before" ? oldText.length : 0;
      text.insert(0, oldSide === "before" ? oldText + shown : shown + oldText);
      text.format(oldAt, oldText.length, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      text.format(shownAt, shown.length, {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
      paragraph.insert(0, [text]);
      blocks.insert(0, [
        makeParagraph("before", [{ text: "Before." }]),
        paragraph,
        makeParagraph("after", [{ text: "After." }]),
      ]);
    });
    const before = editor.getJSON();
    const block = findBlock(editor, 1);
    const shownStart = block.start + (oldSide === "before" ? oldText.length : 0);
    setPos(editor, shownStart + (edge === "end" ? shown.length : 0));
    const target =
      edge === "start"
        ? { from: block.start - 2, to: block.start }
        : { from: block.end, to: block.end + 2 };
    expect(
      applyTargetRangeDelete(editor.view, hiddenProposalRanges(editor.state), target, dir, unit),
    ).toBe(true);
    const middleText = oldSide === "before" ? `${oldText}${shown}` : `${shown}${oldText}`;
    const expectedAll =
      unit === "line"
        ? `Before.\n${middleText}\nAfter.`
        : edge === "start"
          ? `Before.${middleText}\nAfter.`
          : `Before.\n${middleText}After.`;
    expect(allText(editor)).toBe(expectedAll);
    expect(proposalsIn(editor.state.doc).some((proposal) => proposal.id === ref.id)).toBe(true);
    const after = editor.getJSON();
    undoOnce(editor);
    expect(editor.getJSON()).toEqual(before);
    yUndoPluginKey.getState(editor.state)?.undoManager.redo();
    expect(editor.getJSON()).toEqual(after);
    resolveInEditor(editor, "all", "reject");
    expect(allText(editor)).toContain(oldText);
    expect(allText(editor)).not.toContain(shown);
    undoOnce(editor);
    expect(editor.getJSON()).toEqual(after);
    resolveInEditor(editor, "all", "accept");
    expect(allText(editor)).not.toContain(oldText);
    expect(allText(editor)).toContain(shown);
  };

  for (const oldSide of ["before", "after"] as const)
    it.each([
      [-1, "word", "start"],
      [1, "word", "end"],
      [1, "line", "end"],
    ] as const)(
      `handles a mapped %s %s deletion at the shown %s with the original ${oldSide}`,
      (dir, unit, edge) => checkMappedBoundary(dir, unit, edge, oldSide),
    );

  it("handles a word deletion whose target range touches a hidden original edge", () => {
    const oldText = "Old original words.";
    const shown = "New replacement words.";
    const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
    for (const oldSide of ["before", "after"] as const) {
      const { editor } = openFixture((blocks) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
        const text = new Y.XmlText();
        const oldAt = oldSide === "before" ? 0 : shown.length;
        const shownAt = oldSide === "before" ? oldText.length : 0;
        text.insert(0, oldSide === "before" ? oldText + shown : shown + oldText);
        text.format(oldAt, oldText.length, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
        text.format(shownAt, shown.length, {
          [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
          [GENERATED_MARK]: {},
        });
        paragraph.insert(0, [text]);
        blocks.insert(0, [paragraph]);
      });
      const before = editor.getJSON();
      const block = findBlock(editor, 0);
      const shownStart = block.start + (oldSide === "before" ? oldText.length : 0);
      const from = oldSide === "before" ? shownStart : shownStart + "New replacement ".length;
      const to = oldSide === "before" ? shownStart + "New".length : shownStart + shown.length;
      setPos(editor, oldSide === "before" ? to : from);
      expect(
        applyTargetRangeDelete(
          editor.view,
          hiddenProposalRanges(editor.state),
          { from, to },
          oldSide === "before" ? -1 : 1,
          "word",
        ),
      ).toBe(true);
      expect(hiddenTextParts(editor)).toEqual([oldText]);
      expect(visibleText(editor)).toBe(
        oldSide === "before" ? " replacement words." : "New replacement ",
      );
      undoOnce(editor);
      expect(editor.getJSON()).toEqual(before);
    }
  });

  it.each([
    ["Backspace", { altKey: true }],
    ["Delete", { ctrlKey: true }],
  ] as const)("lets modified %s inside shown words reach beforeinput", (key, mods) => {
    const oldText = "Old original words.";
    const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
    const { editor } = openFixture((blocks) => {
      const changed = new Y.XmlElement("paragraph");
      changed.setAttribute(BLOCK_ID_ATTRIBUTE, "changed");
      const text = new Y.XmlText();
      text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
      text.insert(oldText.length, "New replacement words.", {
        [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
        [GENERATED_MARK]: {},
      });
      changed.insert(0, [text]);
      blocks.insert(0, [changed]);
    });
    const block = findBlock(editor, 0);
    setPos(editor, block.start + oldText.length + "New ".length);
    const before = editor.getJSON();
    const plugin = editor.state.plugins.find((p) =>
      (p as unknown as { key: string }).key.startsWith("hiddenProposalEdit$"),
    );
    if (!plugin?.props.handleKeyDown) throw new Error("The hidden Proposal handler is missing.");
    const event = {
      key,
      keyCode: key === "Backspace" ? 8 : 46,
      isComposing: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      ...mods,
      preventDefault() {
        throw new Error("The word key was taken before beforeinput.");
      },
    };
    expect(
      plugin.props.handleKeyDown.call(plugin, editor.view, event as unknown as KeyboardEvent),
    ).toBe(false);
    expect(editor.getJSON()).toEqual(before);
  });

  it.each([
    [
      "Option+Backspace",
      "Backspace",
      { altKey: true },
      "New replacement words.",
      "New replacement ",
    ],
    ["Option+Delete", "Delete", { altKey: true }, "New ", "New  words."],
    ["Ctrl+Delete", "Delete", { ctrlKey: true }, "New ", "New  words."],
  ] as const)(
    "%s changes only shown text in a rewritten paragraph",
    (_name, key, mods, prefix, expected) => {
      const oldText = "Old original words.";
      const shown = "New replacement words.";
      const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
      const { editor } = openFixture((blocks) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
        const text = new Y.XmlText();
        text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
        text.insert(oldText.length, shown, {
          [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
          [GENERATED_MARK]: {},
        });
        paragraph.insert(0, [text]);
        blocks.insert(0, [paragraph]);
      });
      const before = editor.getJSON();
      const block = findBlock(editor, 0);
      setPos(editor, block.start + oldText.length + prefix.length);
      const input =
        key === "Backspace"
          ? "deleteWordBackward"
          : "metaKey" in mods
            ? "deleteSoftLineForward"
            : "deleteWordForward";
      expect(fireBeforeInput(editor, input)).toBe(true);
      expect(hiddenTextParts(editor)).toEqual([oldText]);
      expect(visibleText(editor)).toBe(expected);
      const after = editor.getJSON();
      undoOnce(editor);
      expect(editor.getJSON()).toEqual(before);
      yUndoPluginKey.getState(editor.state)?.undoManager.redo();
      expect(editor.getJSON()).toEqual(after);
    },
  );

  for (const context of ["paragraph", "heading", "list", "cell"] as const) {
    it.each([
      ["word backward", "Backspace", { altKey: true }, "New replacement ", "New words."],
      ["word forward", "Delete", { altKey: true }, "New ", "New  words."],
      ["line forward", "Delete", { metaKey: true }, "New ", "New "],
    ] as const)(
      `%s keeps the original in a rewritten ${context}`,
      (_name, key, mods, prefix, expected) => {
        const oldText = "Old original words.";
        const shown = "New replacement words.";
        const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
        const { editor } = openFixture((blocks) => {
          const replacement = new Y.XmlElement(context === "heading" ? "heading" : "paragraph");
          replacement.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
          if (context === "heading") replacement.setAttribute("level", "2");
          const text = new Y.XmlText();
          text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
          text.insert(oldText.length, shown, {
            [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
            [GENERATED_MARK]: {},
          });
          replacement.insert(0, [text]);
          const before = makeParagraph("before", [{ text: "Before." }]);
          const after = makeParagraph("after", [{ text: "After." }]);
          if (context === "list") {
            const list = new Y.XmlElement("bulletList");
            list.insert(
              0,
              [before, replacement, after].map((paragraph) => {
                const item = new Y.XmlElement("listItem");
                item.insert(0, [paragraph]);
                return item;
              }),
            );
            blocks.insert(0, [list]);
          } else if (context === "cell") {
            const cell = new Y.XmlElement("tableCell");
            cell.insert(0, [before, replacement, after]);
            const row = new Y.XmlElement("tableRow");
            row.insert(0, [cell]);
            const table = new Y.XmlElement("table");
            table.insert(0, [row]);
            blocks.insert(0, [table]);
          } else blocks.insert(0, [before, replacement, after]);
        });
        const before = editor.getJSON();
        const block = findBlock(editor, 1);
        setPos(editor, block.start + oldText.length + prefix.length);
        const input =
          key === "Backspace"
            ? "deleteWordBackward"
            : "metaKey" in mods
              ? "deleteSoftLineForward"
              : "deleteWordForward";
        expect(fireBeforeInput(editor, input)).toBe(true);
        expect(hiddenTextParts(editor)).toEqual([oldText]);
        expect(visibleText(editor)).toBe(`Before.\n${expected}\nAfter.`);
        const after = editor.getJSON();
        undoOnce(editor);
        expect(editor.getJSON()).toEqual(before);
        yUndoPluginKey.getState(editor.state)?.undoManager.redo();
        expect(editor.getJSON()).toEqual(after);
      },
    );
  }

  for (const side of ["before", "after"] as const)
    for (const kind of ["insert", "delete"] as const)
      for (const input of ["plain", "word"] as const)
        for (const oldSide of ["before", "after"] as const)
          it(`selects a ${kind} picture ${side} a rewritten paragraph with ${input} deletion and original ${oldSide}`, () => {
            const oldText = "Old original words.";
            const shown = "New replacement words.";
            const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
            const { editor } = openFixture((blocks) => {
              const picture = new Y.XmlElement("picture");
              picture.setAttribute(BLOCK_ID_ATTRIBUTE, "near-picture");
              picture.setAttribute("src", "data:image/png;base64,AA==");
              picture.setAttribute("alt", "A picture");
              setProposal(
                picture,
                blockProposal(
                  { id: "picture-change", request: "picture-request" },
                  kind,
                  kind === "delete" ? NODE_CHARACTER : "",
                ),
              );
              const paragraph = new Y.XmlElement("paragraph");
              paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
              const text = new Y.XmlText();
              const oldAt = oldSide === "before" ? 0 : shown.length;
              const shownAt = oldSide === "before" ? oldText.length : 0;
              text.insert(0, oldSide === "before" ? oldText + shown : shown + oldText);
              text.format(oldAt, oldText.length, {
                [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref,
              });
              text.format(shownAt, shown.length, {
                [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
                [GENERATED_MARK]: {},
              });
              paragraph.insert(0, [text]);
              blocks.insert(0, side === "before" ? [picture, paragraph] : [paragraph, picture]);
            });
            const before = editor.getJSON();
            const block = findBlock(editor, 0);
            const shownStart = block.start + (oldSide === "before" ? oldText.length : 0);
            setPos(editor, shownStart + (side === "after" ? shown.length : 0));
            const dir = side === "before" ? -1 : 1;
            const target =
              side === "before"
                ? { from: block.start - 2, to: block.start }
                : { from: block.end, to: block.end + 2 };
            const key = side === "before" ? "Backspace" : "Delete";
            if (input === "plain") expect(pressKey(editor, key)).toBe(true);
            else
              expect(
                applyTargetRangeDelete(
                  editor.view,
                  hiddenProposalRanges(editor.state),
                  target,
                  dir,
                  "word",
                ),
              ).toBe(true);
            expect(editor.state.selection).toBeInstanceOf(NodeSelection);
            expect(editor.state.selection.$from.nodeAfter?.attrs.id).toBe("near-picture");
            expect(editor.getJSON()).toEqual(before);
            expect(pressKey(editor, key)).toBe(true);
            expect(JSON.stringify(editor.getJSON())).not.toContain('"id":"near-picture"');
            undoOnce(editor);
            expect(editor.getJSON()).toEqual(before);
          });

  const wordMod = process.platform === "darwin" ? { altKey: true } : { ctrlKey: true };
  for (const direction of ["out of"] as const)
    it.each([
      ["Backspace", "Backspace", {}],
      ["Delete", "Delete", {}],
      ["word Backspace", "Backspace", wordMod],
      ["word Delete", "Delete", wordMod],
    ] as const)(
      `%s keeps the original when selecting ${direction} a rewritten paragraph`,
      (_name, key, mods) => {
        const oldText = "Old original words.";
        const shown = "New replacement words.";
        const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
        const { editor } = openFixture((blocks) => {
          const replacement = new Y.XmlElement("paragraph");
          replacement.setAttribute(BLOCK_ID_ATTRIBUTE, "recorded-paragraph");
          const text = new Y.XmlText();
          text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
          text.insert(oldText.length, shown, {
            [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
            [GENERATED_MARK]: {},
          });
          replacement.insert(0, [text]);
          blocks.insert(0, [
            makeParagraph("before", [{ text: "Before." }]),
            replacement,
            makeParagraph("after", [{ text: "After." }]),
          ]);
        });
        const before = editor.getJSON();
        const middle = findBlock(editor, 1);
        const last = findBlock(editor, 2);
        const split = middle.start + oldText.length + "New ".length;
        setPos(editor, split, last.end - 1);
        expect(pressKey(editor, key, mods)).toBe(true);
        const textAfter = allText(editor);
        const after = editor.getJSON();
        undoOnce(editor);
        expect(editor.getJSON()).toEqual(before);
        yUndoPluginKey.getState(editor.state)?.undoManager.redo();
        expect(editor.getJSON()).toEqual(after);
        expect(textAfter).toContain(oldText);
        expect(textAfter).not.toContain(shown);
        expect(textAfter).toContain("New ");
        expect(textAfter).not.toContain("replacement words.");
        expect(textAfter).not.toContain("After");
      },
    );

  describe(".change-hidden removed blocks in a rewritten section", () => {
    const buildSection = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeHeading("h1", 2, [
          { text: "Old Section", kind: "delete", id: "chg-h" },
          { text: "New Section", kind: "insert", id: "chg-h" },
        ]),
        makeParagraph("rem1", [{ text: "Removed secret line." }], {
          kind: "delete",
          id: "chg-rem",
        }),
        makeParagraph("plain1", [{ text: "Following line." }]),
        makeParagraph("rw2", [
          { text: "Old tail.", kind: "delete", id: "chg-t" },
          { text: "New tail.", kind: "insert", id: "chg-t" },
        ]),
      ]);
    };

    const buildSectionWithAdded = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeHeading("h1", 2, [
          { text: "Old Section", kind: "delete", id: "chg-h" },
          { text: "New Section", kind: "insert", id: "chg-h" },
        ]),
        makeParagraph("rem1", [{ text: "Removed secret line." }], {
          kind: "delete",
          id: "chg-rem",
        }),
        makeParagraph("add1", [{ text: "Added block line.", kind: "insert", id: "chg-add" }], {
          kind: "insert",
          id: "chg-add",
        }),
      ]);
    };

    const buildMidSection = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeHeading("h1", 2, [
          { text: "Old Section", kind: "delete", id: "chg-h" },
          { text: "New Section", kind: "insert", id: "chg-h" },
        ]),
        makeParagraph("p1", [{ text: "Before hidden." }]),
        makeParagraph("rem1", [{ text: "Removed secret line." }], {
          kind: "delete",
          id: "chg-rem",
        }),
        makeParagraph("p2", [{ text: "After hidden." }]),
        makeParagraph("rw2", [
          { text: "Old two.", kind: "delete", id: "chg-2" },
          { text: "New two.", kind: "insert", id: "chg-2" },
        ]),
        makeParagraph("rw3", [
          { text: "Old three.", kind: "delete", id: "chg-3" },
          { text: "New three.", kind: "insert", id: "chg-3" },
        ]),
      ]);
    };

    const sectionCases: TableCase[] = [
      {
        name: "change-hidden (collapsed): Backspace at start of following paragraph skips hidden removed block and joins into heading",
        build: buildSection,
        act: (ed) => {
          const p = findBlock(ed, 2);
          setPos(ed, p.start);
          pressKey(ed, "Backspace");
        },
        visible: "Old SectionNew SectionFollowing line.\nRemoved secret line.\nNew tail.",
        accepted: "New SectionFollowing line.\nNew tail.",
        rejected: "Old SectionFollowing line.\nRemoved secret line.\nOld tail.",
      },
      {
        name: "change-hidden (collapsed): Delete at end of heading skips hidden removed block and joins following paragraph",
        build: buildSection,
        act: (ed) => {
          const h = findBlock(ed, 0);
          setPos(ed, h.end);
          pressKey(ed, "Delete");
        },
        visible: "Old SectionNew SectionFollowing line.\nRemoved secret line.\nNew tail.",
        accepted: "New SectionFollowing line.\nNew tail.",
        rejected: "Old SectionFollowing line.\nRemoved secret line.\nOld tail.",
      },
      {
        name: "change-hidden (collapsed mid-section): Backspace after hidden removed block joins paragraphs while keeping block hidden",
        build: buildMidSection,
        act: (ed) => {
          const p2 = findBlock(ed, 3);
          setPos(ed, p2.start);
          pressKey(ed, "Backspace");
        },
        visible: "New Section\nBefore hidden.After hidden.\nNew two.\nNew three.",
        hidden: ["Old Section", "Removed secret line.", "Old two.", "Old three."],
        accepted: "New Section\nBefore hidden.After hidden.\nNew two.\nNew three.",
        rejected:
          "Old Section\nBefore hidden.After hidden.\nRemoved secret line.\nOld two.\nOld three.",
      },
      {
        name: "change-hidden (collapsed mid-section): Delete before hidden removed block joins paragraphs while keeping block hidden",
        build: buildMidSection,
        act: (ed) => {
          const p1 = findBlock(ed, 1);
          setPos(ed, p1.end);
          pressKey(ed, "Delete");
        },
        visible: "New Section\nBefore hidden.After hidden.\nNew two.\nNew three.",
        hidden: ["Old Section", "Removed secret line.", "Old two.", "Old three."],
        accepted: "New Section\nBefore hidden.After hidden.\nNew two.\nNew three.",
        rejected:
          "Old Section\nBefore hidden.After hidden.\nRemoved secret line.\nOld two.\nOld three.",
      },
      {
        name: "change-hidden (collapsed): Backspace at start of added block does nothing (incompatible block proposal, Rule 4)",
        build: buildSectionWithAdded,
        act: (ed) => {
          const add = findBlock(ed, 2);
          setPos(ed, add.start);
          pressKey(ed, "Backspace");
        },
        visible: "New Section\nAdded block line.",
        hidden: ["Old Section", "Removed secret line."],
        accepted: "New Section\nAdded block line.",
        rejected: "Old Section\nRemoved secret line.",
        expectUndo: false,
      },
      {
        name: "change-hidden (original SHOWN): removed block is visible and not in hidden ranges",
        build: buildSection,
        opts: { showOriginalAt: 2 },
        act: (ed) => {
          const p = findBlock(ed, 2);
          setPos(ed, p.start + 1);
          pressKey(ed, "Backspace");
        },
        visible: "Old SectionNew Section\nRemoved secret line.\nollowing line.\nOld tail.New tail.",
        hidden: [],
        accepted: "New Section\nollowing line.\nNew tail.",
        rejected: "Old Section\nRemoved secret line.\nollowing line.\nOld tail.",
      },
    ];

    for (const tc of sectionCases) {
      // protects=.change-hidden removed blocks are skipped by Backspace/Delete without removing them, incompatible block joins are blocked, and Refuse/1-Undo restore them; fails_when=a hidden removed block is erased or corrupted
      it(tc.name, () => runTableCase(tc));
    }
  });

  describe(".proposal-applying inline and block deletions", () => {
    const buildInlineApplying = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeParagraph("p1", [{ text: "Before." }]),
        makeParagraph("p2", [
          { text: "alpha " },
          { text: "OLD ", kind: "delete" },
          { text: "beta", kind: "insert" },
        ]),
        makeParagraph("p3", [{ text: "After." }]),
      ]);
    };

    const buildTrailingApplying = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeParagraph("p1", [{ text: "Hello" }, { text: " world", kind: "delete" }]),
        makeParagraph("p2", [{ text: "Next." }]),
      ]);
    };

    const buildBlockApplying = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeParagraph("p1", [{ text: "Top." }]),
        makeParagraph("p2", [{ text: "Applying deleted block." }], { kind: "delete", id: "b-del" }),
        makeParagraph("p3", [{ text: "Bottom." }]),
      ]);
    };

    const applyingCases: TableCase[] = [
      {
        name: "applying(inline middle): Backspace right after hidden stretch deletes visible char before it",
        build: buildInlineApplying,
        opts: { applying: true },
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start + "alpha OLD ".length);
          pressKey(ed, "Backspace");
        },
        visible: "Before.\nalphabeta\nAfter.",
        hidden: ["OLD "],
        accepted: "Before.\nalphabeta\nAfter.",
        rejected: "Before.\nalphaOLD \nAfter.",
      },
      {
        name: "applying(inline middle): Delete right before hidden stretch deletes visible char after it",
        build: buildInlineApplying,
        opts: { applying: true },
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start + "alpha ".length);
          pressKey(ed, "Delete");
        },
        visible: "Before.\nalpha eta\nAfter.",
        hidden: ["OLD "],
        accepted: "Before.\nalpha eta\nAfter.",
        rejected: "Before.\nalpha OLD \nAfter.",
      },
      {
        name: "applying(inline middle): beforeinput deleteWordBackward right after hidden stretch deletes visible word before it",
        build: buildInlineApplying,
        opts: { applying: true },
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start + "alpha OLD ".length);
          expect(fireBeforeInput(ed, "deleteWordBackward")).toBe(true);
        },
        visible: "Before.\nbeta\nAfter.",
        hidden: ["OLD "],
        accepted: "Before.\nbeta\nAfter.",
        rejected: "Before.\nOLD \nAfter.",
      },
      {
        name: "applying(inline middle): beforeinput deleteWordForward right before hidden stretch deletes visible word after it",
        build: buildInlineApplying,
        opts: { applying: true },
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start + "alpha ".length);
          expect(fireBeforeInput(ed, "deleteWordForward")).toBe(true);
        },
        visible: "Before.\nalpha \nAfter.",
        hidden: ["OLD "],
        accepted: "Before.\nalpha \nAfter.",
        rejected: "Before.\nalpha OLD \nAfter.",
      },
      {
        name: "applying(inline trailing): Delete right before trailing hidden stretch joins next paragraph",
        build: buildTrailingApplying,
        opts: { applying: true },
        act: (ed) => {
          const p1 = findBlock(ed, 0);
          setPos(ed, p1.start + "Hello".length);
          pressKey(ed, "Delete");
        },
        visible: "HelloNext.",
        hidden: [" world"],
        accepted: "HelloNext.",
        rejected: "Hello worldNext.",
      },
      {
        name: "applying(inline trailing): Backspace at start of next paragraph joins while keeping trailing hidden stretch",
        build: buildTrailingApplying,
        opts: { applying: true },
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start);
          pressKey(ed, "Backspace");
        },
        visible: "HelloNext.",
        hidden: [" world"],
        accepted: "HelloNext.",
        rejected: "Hello worldNext.",
      },
      {
        name: "applying(block delete): Backspace at start of block after skips hidden applying block and joins with top",
        build: buildBlockApplying,
        opts: { applying: true },
        act: (ed) => {
          const p3 = findBlock(ed, 2);
          setPos(ed, p3.start);
          pressKey(ed, "Backspace");
        },
        visible: "Top.Bottom.",
        hidden: ["Applying deleted block."],
        accepted: "Top.Bottom.",
        rejected: "Top.Bottom.\nApplying deleted block.",
      },
      {
        name: "applying(block delete): Delete at end of top skips hidden applying block and joins bottom",
        build: buildBlockApplying,
        opts: { applying: true },
        act: (ed) => {
          const p1 = findBlock(ed, 0);
          setPos(ed, p1.end);
          pressKey(ed, "Delete");
        },
        visible: "Top.Bottom.",
        hidden: ["Applying deleted block."],
        accepted: "Top.Bottom.",
        rejected: "Top.Bottom.\nApplying deleted block.",
      },
    ];

    for (const tc of applyingCases) {
      // protects=.proposal-applying hidden inline and block deletions are never erased by adjacent keys; fails_when=an applying deletion is removed by Backspace or Delete
      it(tc.name, () => runTableCase(tc));
    }
  });

  describe("containers, Rule 4 boundaries, selections, and beforeinput variants", () => {
    const firstParagraphBuild = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeParagraph("p1", [
          { text: "Old first.", kind: "delete" },
          { text: "New first.", kind: "insert" },
        ]),
      ]);
    };

    const headingBuild = (blocks: Y.XmlFragment) => {
      blocks.insert(0, [
        makeParagraph("p0", [{ text: "Intro." }]),
        makeHeading("h1", 2, [
          { text: "Old Heading", kind: "delete" },
          { text: "New Heading", kind: "insert" },
        ]),
      ]);
    };

    const listBuild = (blocks: Y.XmlFragment) => {
      const list = new Y.XmlElement("bulletList");
      list.setAttribute(BLOCK_ID_ATTRIBUTE, "lst-1");
      const li1 = new Y.XmlElement("listItem");
      li1.insert(0, [makeParagraph("li-p1", [{ text: "Item one." }])]);
      const li2 = new Y.XmlElement("listItem");
      li2.insert(0, [
        makeParagraph("li-p2", [
          { text: "Old item two.", kind: "delete" },
          { text: "New item two.", kind: "insert" },
        ]),
      ]);
      list.insert(0, [li1, li2]);
      blocks.insert(0, [list]);
    };

    const firstListItemBuild = (blocks: Y.XmlFragment) => {
      const list = new Y.XmlElement("bulletList");
      list.setAttribute(BLOCK_ID_ATTRIBUTE, "lst-1");
      const li1 = new Y.XmlElement("listItem");
      li1.insert(0, [
        makeParagraph("li-p1", [
          { text: "Old first item.", kind: "delete" },
          { text: "New first item.", kind: "insert" },
        ]),
      ]);
      list.insert(0, [li1]);
      blocks.insert(0, [list]);
    };

    const tableBuild = (blocks: Y.XmlFragment) => {
      const tbl = new Y.XmlElement("table");
      tbl.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-1");
      const row = new Y.XmlElement("tableRow");
      const c1 = new Y.XmlElement("tableCell");
      c1.insert(0, [makeParagraph("c1-p1", [{ text: "Cell A" }])]);
      const c2 = new Y.XmlElement("tableCell");
      c2.insert(0, [
        makeParagraph("c2-p1", [
          { text: "Old cell B", kind: "delete" },
          { text: "New cell B", kind: "insert" },
        ]),
      ]);
      row.insert(0, [c1, c2]);
      tbl.insert(0, [row]);
      blocks.insert(0, [tbl]);
    };

    const hrBoundaryBuild = (blocks: Y.XmlFragment) => {
      const hr = new Y.XmlElement("horizontalRule");
      hr.setAttribute(BLOCK_ID_ATTRIBUTE, "hr-1");
      blocks.insert(0, [
        makeParagraph("p1", [{ text: "Above rule." }]),
        hr,
        makeParagraph("p2", [
          { text: "Old below rule.", kind: "delete" },
          { text: "New below rule.", kind: "insert" },
        ]),
      ]);
    };

    const containerCases: TableCase[] = [
      {
        name: "Note's first paragraph: Backspace at visual start does nothing (Rule 4)",
        build: firstParagraphBuild,
        act: (ed) => {
          const p1 = findBlock(ed, 0);
          setPos(ed, p1.start + "Old first.".length);
          pressKey(ed, "Backspace");
        },
        visible: "New first.",
        hidden: ["Old first."],
        accepted: "New first.",
        rejected: "Old first.",
        expectUndo: false,
      },
      {
        name: "Note's first paragraph: Enter at visual start inserts empty paragraph before",
        build: firstParagraphBuild,
        act: (ed) => {
          const p1 = findBlock(ed, 0);
          setPos(ed, p1.start + "Old first.".length);
          pressKey(ed, "Enter");
        },
        visible: "\nNew first.",
        hidden: ["Old first."],
        accepted: "\nNew first.",
        rejected: "\nOld first.",
      },
      {
        name: "Heading: Backspace at visual start joins into previous paragraph",
        build: headingBuild,
        act: (ed) => {
          const h1 = findBlock(ed, 1);
          setPos(ed, h1.start + "Old Heading".length);
          pressKey(ed, "Backspace");
        },
        visible: "Intro.Old HeadingNew Heading",
        accepted: "Intro.New Heading",
        rejected: "Intro.Old Heading",
      },
      {
        name: "List item (2nd): Backspace at visual start joins into 1st item keeping hidden original",
        build: listBuild,
        act: (ed) => {
          const li2 = findBlock(ed, 1);
          setPos(ed, li2.start + "Old item two.".length);
          pressKey(ed, "Backspace");
        },
        visible: "Item one.Old item two.New item two.",
        accepted: "Item one.New item two.",
        rejected: "Item one.Old item two.",
      },
      {
        name: "List item (1st): Delete at end joins 2nd rewritten item keeping hidden original",
        build: listBuild,
        act: (ed) => {
          const li1 = findBlock(ed, 0);
          setPos(ed, li1.end);
          pressKey(ed, "Delete");
        },
        visible: "Item one.Old item two.New item two.",
        accepted: "Item one.New item two.",
        rejected: "Item one.Old item two.",
      },
      {
        name: "List item (1st rewritten): Backspace at visual start lifts out of list keeping hidden original",
        build: firstListItemBuild,
        act: (ed) => {
          const li1 = findBlock(ed, 0);
          setPos(ed, li1.start + "Old first item.".length);
          pressKey(ed, "Backspace");
        },
        visible: "New first item.",
        hidden: ["Old first item."],
        accepted: "New first item.",
        rejected: "Old first item.",
      },
      {
        name: "Table cell: Backspace at visual start does not cross cell boundary (Rule 4)",
        build: tableBuild,
        act: (ed) => {
          const c2 = findBlock(ed, 1);
          setPos(ed, c2.start + "Old cell B".length);
          pressKey(ed, "Backspace");
        },
        visible: "Cell A\nNew cell B",
        hidden: ["Old cell B"],
        accepted: "Cell A\nNew cell B",
        rejected: "Cell A\nOld cell B",
        expectUndo: false,
      },
      {
        name: "Horizontal rule boundary: Backspace removes the empty rule",
        build: hrBoundaryBuild,
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start + "Old below rule.".length);
          pressKey(ed, "Backspace");
          expect(JSON.stringify(ed.getJSON())).not.toContain('"type":"horizontalRule"');
        },
        visible: "Above rule.\nNew below rule.",
        hidden: ["Old below rule."],
        accepted: "Above rule.\nNew below rule.",
        rejected: "Above rule.\nOld below rule.",
      },
    ];

    for (const tc of containerCases) {
      // protects=container boundaries keep hidden originals and pending changes, including when an empty rule is removed
      it(tc.name, () => runTableCase(tc));
    }

    const selectionCases: TableCase[] = [
      {
        name: "single-paragraph whole selection + Backspace deletes only visible words, keeping hidden original",
        build: buildRewrittenEn,
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start, p2.end);
          pressKey(ed, "Backspace");
        },
        visible: "First line.\nOld original words.\nLast line.",
        accepted: "First line.\n\nLast line.",
        rejected: "First line.\nOld original words.\nLast line.",
      },
      {
        name: "single-paragraph whole selection + deleteByCut deletes only visible words",
        build: buildRewrittenEn,
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start, p2.end);
          expect(fireBeforeInput(ed, "deleteByCut")).toBe(true);
        },
        visible: "First line.\nOld original words.\nLast line.",
        accepted: "First line.\n\nLast line.",
        rejected: "First line.\nOld original words.\nLast line.",
      },
      {
        name: "single-paragraph whole selection + insertReplacementText replaces only visible words",
        build: buildRewrittenEn,
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start, p2.end);
          expect(fireBeforeInput(ed, "insertReplacementText", "Replaced.")).toBe(true);
        },
        visible: "First line.\nOld original words.Replaced.\nLast line.",
        accepted: "First line.\nReplaced.\nLast line.",
        rejected: "First line.\nOld original words.Replaced.\nLast line.",
      },
      {
        name: "single-paragraph partial selection overlapping hidden original deletes only selected visible prefix",
        build: buildRewrittenEn,
        act: (ed) => {
          const p2 = findBlock(ed, 1);
          setPos(ed, p2.start + 5, p2.start + "Old original words.New ".length);
          pressKey(ed, "Backspace");
        },
        visible: "First line.\nreplacement words.\nLast line.",
        hidden: ["Old original words."],
        accepted: "First line.\nreplacement words.\nLast line.",
        rejected: "First line.\nOld original words.\nLast line.",
      },
      {
        name: "multi-paragraph whole selection removes paragraphs as today and 1 Undo brings everything back",
        build: buildRewrittenEn,
        act: (ed) => {
          const p1 = findBlock(ed, 0);
          const p3 = findBlock(ed, 2);
          setPos(ed, p1.start, p3.end);
          pressKey(ed, "Backspace");
        },
        visible: "",
        hidden: [],
        accepted: "",
        rejected: "",
      },
    ];

    for (const tc of selectionCases) {
      // protects=Rule 6 selection behavior (single-paragraph keeps hidden original, multi-paragraph whole selection removes as today, 1 Undo restores everything); fails_when=single-paragraph selection erases hidden original or multi-paragraph Undo loses it
      it(tc.name, () => runTableCase(tc));
    }

    // protects=all remaining beforeinput delete types (deleteWordForward, deleteSoftLineForward, deleteHardLineForward, deleteByDrag, insertParagraph) handle hidden stretches without erasing them; fails_when=any beforeinput type leaks through to delete hidden text
    it("handles every remaining beforeinput delete and paragraph type without erasing hidden words", () => {
      const types = [
        "deleteWordBackward",
        "deleteWordForward",
        "deleteSoftLineBackward",
        "deleteHardLineBackward",
        "deleteSoftLineForward",
        "deleteHardLineForward",
        "deleteByDrag",
      ];
      for (const inputType of types) {
        const { editor } = openFixture(buildRewrittenEn);
        const p2 = findBlock(editor, 1);
        setPos(editor, p2.start + "Old original words.".length);
        expect(fireBeforeInput(editor, inputType), inputType).toBe(true);
        expect(allText(editor), inputType).toContain("Old original words.");
      }

      // deleteContentForward right before a rewritten paragraph (end of p1) joins without erasing hidden words.
      {
        const { editor } = openFixture(buildRewrittenEn);
        const p1 = findBlock(editor, 0);
        setPos(editor, p1.end);
        expect(fireBeforeInput(editor, "deleteContentForward")).toBe(true);
        expect(allText(editor)).toContain("Old original words.");
      }

      const { editor } = openFixture(buildRewrittenEn);
      const p2 = findBlock(editor, 1);
      setPos(editor, p2.start + "Old original words.".length);
      expect(fireBeforeInput(editor, "insertParagraph")).toBe(true);
      expect(visibleText(editor)).toBe("First line.\n\nNew replacement words.\nLast line.");
      expect(hiddenTextParts(editor)).toEqual(["Old original words."]);
    });

    // protects=filterTransaction blocks any stray local ProseMirror transaction that tries to delete into a hidden inline original or hidden removed block; fails_when=unhandled browser input deletes hidden Proposal characters
    it("filterTransaction rejects a stray local deletion that eats into a hidden inline original", () => {
      const { editor } = openFixture(buildRewrittenEn);
      const p2 = findBlock(editor, 1);
      const before = allText(editor);
      // Simulate Chromium's native Backspace ReplaceStep deleting across paragraph break + hidden <del>.
      editor.view.dispatch(
        editor.state.tr.delete(p2.pos - 1, p2.start + "Old original words.".length),
      );
      expect(allText(editor)).toBe(before);
    });

    it("accepts a whole-Block removal from another editor", () => {
      const oldText = "Old original words.";
      const ref = { id: "recorded", request: REQ, target: recordedTarget(oldText) };
      const { doc, editor } = openFixture((blocks) => {
        const changed = new Y.XmlElement("paragraph");
        changed.setAttribute(BLOCK_ID_ATTRIBUTE, "changed");
        const text = new Y.XmlText();
        text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
        text.insert(oldText.length, "New words.", {
          [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
          [GENERATED_MARK]: {},
        });
        changed.insert(0, [text]);
        blocks.insert(0, [makeParagraph("before", [{ text: "Before." }]), changed]);
      });
      const changed = findBlock(editor, 1);
      setPos(editor, changed.start + oldText.length);
      const remote = new Y.Doc();
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
      const before = Y.encodeStateVector(doc);
      remote.getXmlFragment(MIND_CONTENT_FIELD).delete(1, 1);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, before), "other-editor");
      expect(allText(editor)).toBe("Before.");
      remote.destroy();
    });

    // protects=Enter over a single-paragraph selection overlapping hidden original collapses caret into the new paragraph so typing after Enter never removes hidden original; fails_when=selection stays non-empty after split
    it("Enter over a single-paragraph selection collapses caret into the new paragraph before typing", () => {
      const { editor } = openFixture(buildRewrittenEn);
      const p2 = findBlock(editor, 1);
      setPos(editor, p2.start, p2.end);
      pressKey(editor, "Enter");
      expect(editor.state.selection.empty).toBe(true);
      typeText(editor, "X");
      expect(allText(editor)).toBe("First line.\nOld original words.\nX\nLast line.");
      resolveInEditor(editor, "all", "reject");
      expect(allText(editor)).toBe("First line.\nOld original words.\nX\nLast line.");
    });

    // protects=Find & Replace (replaceMatches) still works across paragraphs containing collapsed rewritten originals while preserving the hidden original verbatim; fails_when=filterTransaction rejects content-preserving whole-block rebuilds
    it("permits Find & Replace (replaceMatches) that preserves the hidden original verbatim", () => {
      const { editor } = openFixture((blocks) => {
        blocks.insert(0, [
          makeParagraph("p1", [{ text: "NEW in plain line." }]),
          makeParagraph("p2", [
            { text: "Old original.", kind: "delete" },
            { text: "NEW in rewritten line.", kind: "insert" },
          ]),
        ]);
      });
      const matches = findMatches(editor.state.doc, "NEW", { matchCase: true });
      const count = replaceMatches(editor, matches, "UPDATED");
      expect(count).toBe(2);
      expect(allText(editor)).toBe(
        "UPDATED in plain line.\nOld original.UPDATED in rewritten line.",
      );
      resolveInEditor(editor, "all", "reject");
      expect(allText(editor)).toContain("Old original.");
    });

    // protects=multi-step transactions that insert before a hidden stretch then try to delete inside it are caught using per-step mapped ranges; fails_when=stale doc[0] offsets let a multi-step transaction delete hidden text
    it("rejects multi-step transactions that shift offsets before deleting hidden text", () => {
      const { editor } = openFixture(buildRewrittenEn);
      const p2 = findBlock(editor, 1);
      const before = allText(editor);
      const tr = editor.state.tr.insertText("SHIFT_TEN_", 1);
      const shiftedHiddenStart = p2.start + "SHIFT_TEN_".length;
      tr.delete(shiftedHiddenStart, shiftedHiddenStart + 5);
      editor.view.dispatch(tr);
      expect(allText(editor)).toBe(before);
    });

    // protects=Select All + Backspace succeeds when a hidden deleted block sits at the very start or very end of the Note, and 1 Undo brings it back; fails_when=edge containment check blocks Select All + Delete
    it("allows Select All + Backspace when a hidden deleted block is at the start or end of the Note", () => {
      for (const edge of ["start", "end"] as const) {
        const { editor } = openFixture(
          (blocks) => {
            const hidden = makeParagraph("rem", [{ text: "Hidden edge block." }], {
              kind: "delete",
              id: "b-edge",
            });
            const plain = makeParagraph("p1", [{ text: "Visible line." }]);
            blocks.insert(0, edge === "start" ? [hidden, plain] : [plain, hidden]);
          },
          { applying: true },
        );
        const startAll = allText(editor);
        setPos(editor, 1, editor.state.doc.content.size - 1);
        pressKey(editor, "Backspace");
        expect(allText(editor), edge).toBe("");
        undoOnce(editor);
        expect(allText(editor), `${edge} undo`).toBe(startAll);
      }
    });

    // protects=forward Delete when hidden text separates a base char from a combining accent deletes only the combining mark and keeps the next visible character; fails_when=grapheme lookup skips the containing grapheme and deletes the next character too
    it("preserves the following visible character when forward-deleting a combining mark after hidden text", () => {
      const { editor } = openFixture(
        (blocks) => {
          blocks.insert(0, [
            makeParagraph("p1", [
              { text: "a" },
              { text: "X", kind: "delete" },
              { text: "\u0301b", kind: "insert" },
            ]),
          ]);
        },
        { applying: true },
      );
      const p1 = findBlock(editor, 0);
      setPos(editor, p1.start + 1);
      pressKey(editor, "Delete");
      expect(visibleText(editor)).toBe("ab");
      expect(hiddenTextParts(editor)).toEqual(["X"]);
    });

    // protects=clipboard cut and paste over a single-paragraph selection overlapping a hidden original act only on visible text while keeping the hidden original; fails_when=paste is rejected or cut deletes hidden text
    it("handles clipboard cut and paste over a single-paragraph selection overlapping hidden text", () => {
      // Cut uses view.serializeForClipboard and keeps hidden original
      {
        const { editor } = openFixture(buildRewrittenEn);
        const p2 = findBlock(editor, 1);
        setPos(editor, p2.start, p2.end);
        let copied = "";
        let prevented = false;
        const view = Object.assign(Object.create(editor.view), {
          get state() {
            return editor.state;
          },
          dispatch: (tr: Transaction) => editor.view.dispatch(tr),
          serializeForClipboard: (slice: Slice) => {
            let out = slice;
            for (const p of editor.state.plugins) {
              if (p.props.transformCopied) out = p.props.transformCopied.call(p, out, editor.view);
            }
            const text = out.content.textBetween(0, out.content.size, "\n");
            return { dom: { innerHTML: `<p>${text}</p>` }, text };
          },
        });
        const cutEvent = {
          clipboardData: {
            clearData: () => {},
            setData: (type: string, value: string) => {
              if (type === "text/plain") copied = value;
            },
          },
          preventDefault: () => {
            prevented = true;
          },
        } as unknown as ClipboardEvent;
        const handled = editor.state.plugins.some((p) =>
          p.props.handleDOMEvents?.cut?.call(p, view, cutEvent),
        );
        expect(handled && prevented).toBe(true);
        // Copy/Cut of a pending change copies the visible shown words while deleting only visible words.
        expect(copied).toBe("New replacement words.");
        expect(allText(editor)).toBe("First line.\nOld original words.\nLast line.");
      }
      // Paste
      {
        const { editor } = openFixture(buildRewrittenEn);
        const p2 = findBlock(editor, 1);
        setPos(editor, p2.start, p2.end);
        const slice = new Slice(Fragment.from(editor.state.schema.text("Pasted words.")), 0, 0);
        const handled = editor.state.plugins.some((p) =>
          p.props.handlePaste?.call(p, editor.view, {} as ClipboardEvent, slice),
        );
        expect(handled).toBe(true);
        expect(allText(editor)).toBe("First line.\nOld original words.Pasted words.\nLast line.");
        resolveInEditor(editor, "all", "reject");
        expect(allText(editor)).toBe("First line.\nOld original words.Pasted words.\nLast line.");
      }
    });
  });
});
