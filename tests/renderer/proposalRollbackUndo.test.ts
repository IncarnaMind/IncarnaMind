/**
 * Real bound-editor + real Y.UndoManager tests for Undo after a staged Proposal rollback
 * (#4392, comment 7762253550):
 * - Item 3: Undo after a rollback must never leave an empty AI-shell paragraph or revive a
 *   pending paragraph whose request has ended; it gives the Note before the writing plus the
 *   User's own edits.
 * - Item 4: Selecting an AI word in a pending writing, typing over it, Stopping, and pressing
 *   Undo must never bring the AI's word back as plain Note text in AI style (or pending).
 * Covers live sessions and after a restart, in English and Simplified Chinese.
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { MyNotesHistory } from "../../src/renderer/src/editor/myNotes";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { markKeyOf } from "../../src/shared/markKeys";
import { diffStateVectors, type StagedClockRanges } from "../../src/shared/proposalRollback";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { boundEditorTo, pressEnter, typeText } from "../helpers/editor";

const REQUEST = "req-staged-undo";

function makeParagraph(
  id: string,
  text: string,
  opts?: { generated?: boolean; proposalId?: string },
): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (opts?.proposalId) {
    setProposal(p, blockProposal({ id: opts.proposalId, request: REQUEST }, "insert", ""));
  }
  const xmlText = new Y.XmlText();
  if (text.length > 0) {
    xmlText.insert(0, text, opts?.generated ? { [GENERATED_MARK]: {} } : {});
  }
  p.insert(0, [xmlText]);
  return p;
}

function pressBackspace(editor: Editor): void {
  const event = {
    type: "keydown",
    key: "Backspace",
    keyCode: 8,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    preventDefault() {},
    getModifierState: () => false,
  };
  const handled = editor.state.plugins.some((plugin) =>
    plugin.props.handleKeyDown?.call(plugin, editor.view, event as never),
  );
  if (!handled) {
    const { from, to } = editor.state.selection;
    if (from < to) editor.view.dispatch(editor.state.tr.delete(from, to));
  }
}

function paragraphsOf(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isTextblock) {
      out.push(node.textContent);
      return false;
    }
    return true;
  });
  return out;
}

function generatedTextIn(editor: Editor): string {
  let out = "";
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text && node.marks.some((m) => m.type.name === GENERATED_MARK)) {
      out += node.text;
    }
    return true;
  });
  return out;
}

function setCursorAt(editor: Editor, needle: string, offsetInside = 0): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    const idx = node.textContent.indexOf(needle);
    if (idx >= 0) {
      found = pos + 1 + idx + offsetInside;
      return false;
    }
    return true;
  });
  if (found < 0) throw new Error(`Needle "${needle}" not found in "${paragraphsOf(editor).join("\n")}"`);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
  return found;
}

function selectWord(editor: Editor, word: string): void {
  const from = setCursorAt(editor, word, 0);
  const to = from + word.length;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

function stopCapturing(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
}

interface UndoHarness {
  core: Y.Doc;
  coreBlocks: Y.XmlFragment;
  doc: Y.Doc;
  editor: Editor;
  staged: StagedClockRanges;
  sync(): void;
  rollback(): void;
  reopenAfterRestart(): { doc: Y.Doc; editor: Editor };
  destroy(): void;
}

function createUndoHarness(
  setupInitial: (blocks: Y.XmlFragment) => void,
  stageWriting: (blocks: Y.XmlFragment) => void,
): UndoHarness {
  const core = new Y.Doc();
  const coreBlocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => setupInitial(coreBlocks));

  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
  const editor = boundEditorTo(doc, [ProposalReview, MyNotesHistory]);

  const sync = () => {
    Y.applyUpdate(core, Y.encodeStateAsUpdate(doc), "from-editor");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
  };

  // Stage writing AFTER the editor is open, as happens during a live Note conversation.
  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => stageWriting(coreBlocks));
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");

  const rollback = () => {
    sync();
    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === REQUEST, "reject", undefined, staged);
    });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
  };

  const extraDocs: Y.Doc[] = [];
  const extraEditors: Editor[] = [];
  const reopenAfterRestart = () => {
    sync();
    const freshDoc = new Y.Doc();
    Y.applyUpdate(freshDoc, Y.encodeStateAsUpdate(core), "from-core");
    const freshEditor = boundEditorTo(freshDoc, [ProposalReview, MyNotesHistory]);
    extraDocs.push(freshDoc);
    extraEditors.push(freshEditor);
    return { doc: freshDoc, editor: freshEditor };
  };

  const destroy = () => {
    for (const each of extraEditors) each.destroy();
    for (const each of extraDocs) each.destroy();
    editor.destroy();
    doc.destroy();
    core.destroy();
  };

  return { core, coreBlocks, doc, editor, staged, sync, rollback, reopenAfterRestart, destroy };
}

const LANGUAGES = [
  {
    lang: "en",
    opening: "Opening harbour note.",
    aiBlock: "Alpha beta gamma.",
    aiWord: "beta",
    userInsert: "MY_EDIT",
    userBefore: " User pre-note.",
    inlineBefore: "The ferry carried ",
    inlineAi: "212,000 ",
    inlineAiWord: "212,000",
    inlineAfter: "passengers.",
    inlineReplace: "many",
  },
  {
    lang: "zh-CN",
    opening: "开篇港口笔记。",
    aiBlock: "甲词 乙词 丙词。",
    aiWord: "乙词",
    userInsert: "我的修改",
    userBefore: " 用户前注。",
    inlineBefore: "渡轮运送了",
    inlineAi: "二十一万名",
    inlineAiWord: "二十一万",
    inlineAfter: "乘客。",
    inlineReplace: "众多",
  },
] as const;

describe("Undo after staged Proposal rollback (#4392 comment 7762253550)", () => {
  for (const fx of LANGUAGES) {
    // protects=Item 3a: typing inside a pending AI paragraph, rolling back on Stop, then pressing Undo does not leave an empty AI-shell paragraph behind; fails_when=Undo removes User's text and leaves an empty paragraph
    it(`Item 3a (${fx.lang}): type inside pending paragraph -> Stop -> Undo leaves no empty paragraph (live and after restart)`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiWord, 0);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        // Verify #4477 preserved User's words and removed AI text.
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Undo removes User's edit AND must not leave an empty paragraph behind.
        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Persisted state after restart matches cleanly.
        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 3b: pressing Enter inside a pending AI paragraph, typing, rolling back on Stop, then pressing Undo never brings back a pending paragraph whose request ended and never leaves an empty paragraph; fails_when=Undo revives a pending Proposal or AI text or empty paragraph
    it(`Item 3b (${fx.lang}): Enter + type inside pending paragraph -> Stop -> Undo never revives a pending paragraph or AI text`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiWord, 0);
        pressEnter(h.editor);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Exhaust every Undo step created during the rolled-back writing.
        while (h.editor.commands.undo()) {
          h.sync();
          expect(pendingProposals(h.coreBlocks)).toEqual([]);
          expect(generatedTextIn(h.editor)).toBe("");
        }
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
        expect(generatedTextIn(reopened.editor)).toBe("");
      } finally {
        h.destroy();
      }
    });

    // protects=Item 3c: Backspace-joining a pending AI paragraph into User's line, rolling back on Stop, then pressing Undo never revives a pending paragraph or AI words; fails_when=Undo restores the deleted pending block or AI text
    it(`Item 3c (${fx.lang}): Backspace join from pending paragraph into User line -> Stop -> Undo never revives pending paragraph`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiBlock, 0);
        pressBackspace(h.editor);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        while (h.editor.commands.undo()) {
          h.sync();
          expect(pendingProposals(h.coreBlocks)).toEqual([]);
          expect(generatedTextIn(h.editor)).toBe("");
        }
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 4a: selecting an AI word in a pending block writing, typing over it, Stopping, then pressing Undo never brings the AI word back as plain Note text in AI style; fails_when=Undo restores the deleted AI word with GENERATED_MARK
    it(`Item 4a (${fx.lang}): type over AI word in pending block -> Stop -> Undo does not revive AI word`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        selectWord(h.editor, fx.aiWord);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.aiWord);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(generatedTextIn(reopened.editor)).toBe("");
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 4b: selecting an AI word in a pending inline insert, typing over it, Stopping, then pressing Undo never brings the AI word back as plain Note text or pending Proposal; fails_when=Undo restores the deleted inline AI word
    it(`Item 4b (${fx.lang}): type over AI word in pending inline insert -> Stop -> Undo does not revive AI word`, () => {
      const insertAttr = { id: "prop-inline-1", request: REQUEST, summary: "" };
      const h = createUndoHarness(
        (blocks) =>
          blocks.insert(0, [makeParagraph("p-inline", `${fx.inlineBefore}${fx.inlineAfter}`)]),
        (blocks) => {
          const p = blocks.get(0);
          if (!(p instanceof Y.XmlElement)) throw new Error("Expected paragraph");
          const text = p.get(0);
          if (!(text instanceof Y.XmlText)) throw new Error("Expected XmlText");
          text.insert(fx.inlineBefore.length, fx.inlineAi, {
            [GENERATED_MARK]: {},
            [markKeyOf(PROPOSAL_INSERT_MARK, insertAttr.id)]: insertAttr,
          });
        },
      );
      try {
        stopCapturing(h.editor);
        selectWord(h.editor, fx.inlineAiWord);
        typeText(h.editor, fx.inlineReplace);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor).join("\n")).toContain(fx.inlineReplace);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.inlineAiWord);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([`${fx.inlineBefore}${fx.inlineAfter}`]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.inlineAiWord);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([`${fx.inlineBefore}${fx.inlineAfter}`]);
        expect(generatedTextIn(reopened.editor)).toBe("");
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Control: User edits made before the writing (and in their own paragraph while the writing is pending) still undo cleanly after rollback; fails_when=rollback wipes unrelated User Undo steps
    it(`Control (${fx.lang}): User's own edit before writing and inside writing undo cleanly in order after rollback`, () => {
      const core = new Y.Doc();
      const coreBlocks = core.getXmlFragment(MIND_CONTENT_FIELD);
      core.transact(() => coreBlocks.insert(0, [makeParagraph("p-open", fx.opening)]));

      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
      const editor = boundEditorTo(doc, [ProposalReview, MyNotesHistory]);

      try {
        // Step 1: User edits their own line BEFORE AI writing.
        stopCapturing(editor);
        setCursorAt(editor, fx.opening, fx.opening.length);
        typeText(editor, fx.userBefore);
        stopCapturing(editor);
        Y.applyUpdate(core, Y.encodeStateAsUpdate(doc), "from-editor");

        // AI stages pending writing.
        const before = Y.decodeStateVector(Y.encodeStateVector(core));
        core.transact(() => {
          coreBlocks.insert(coreBlocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]);
        });
        const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");

        // Step 2: User types inside the pending AI writing.
        stopCapturing(editor);
        selectWord(editor, fx.aiWord);
        typeText(editor, fx.userInsert);
        stopCapturing(editor);

        // Stop / rollback.
        Y.applyUpdate(core, Y.encodeStateAsUpdate(doc), "from-editor");
        core.transact(() => {
          resolveProposals(
            coreBlocks,
            (ref) => ref.request === REQUEST,
            "reject",
            undefined,
            staged,
          );
        });
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");

        expect(paragraphsOf(editor)).toEqual([`${fx.opening}${fx.userBefore}`, fx.userInsert]);

        // Undo 1: removes User's edit inside the rolled-back writing (no AI word, no empty paragraph).
        expect(editor.commands.undo()).toBe(true);
        expect(paragraphsOf(editor)).toEqual([`${fx.opening}${fx.userBefore}`]);
        expect(generatedTextIn(editor)).toBe("");
        expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);

        // Undo 2: removes User's own edit from before the writing.
        expect(editor.commands.undo()).toBe(true);
        expect(paragraphsOf(editor)).toEqual([fx.opening]);
      } finally {
        editor.destroy();
        doc.destroy();
        core.destroy();
      }
    });
  }
});
