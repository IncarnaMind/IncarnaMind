/**
 * Undo and Redo after a staged writing is stopped (#4392), through a real bound editor and its real
 * Y.UndoManager: the stopped writing's words never come back, the User's own words always do, and
 * other edits, Accept and Reject undo as ever. An empty paragraph left by Undo is fine.
 */
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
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
import { MyNotesHistory } from "../../src/renderer/src/editor/myNotes";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { markKeyOf } from "../../src/shared/markKeys";
import { diffStateVectors } from "../../src/shared/proposalRollback";
import {
  pendingProposals,
  recordProposalRequest,
  resolveProposals,
} from "../../src/shared/proposals";
import { boundEditorTo, pressEnter, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

const REQUEST = "req-staged-undo";
const OPENING = "Opening harbour note.";
const AI_BLOCK = "Alpha beta gamma.";
const AI_WORD = "beta";
const USER_INSERT = "MY_EDIT";
const USER_AFTER = " EXTRA";
const INLINE_BEFORE = "The ferry carried ";
const INLINE_AI = "212,000 ";
const INLINE_AI_WORD = "212,000";
const INLINE_AFTER = "passengers.";
const INLINE_REPLACE = "many";

function makeParagraph(
  id: string,
  text: string,
  opts?: { generated?: boolean; proposalId?: string; request?: string },
): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (opts?.proposalId) {
    setProposal(
      p,
      blockProposal({ id: opts.proposalId, request: opts.request ?? REQUEST }, "insert", ""),
    );
  }
  const xmlText = new Y.XmlText();
  if (text.length > 0) {
    xmlText.insert(0, text, opts?.generated ? { [GENERATED_MARK]: {} } : {});
  }
  p.insert(0, [xmlText]);
  return p;
}

const aiParagraph = () =>
  makeParagraph("p-ai", AI_BLOCK, { generated: true, proposalId: "prop-1" });

function recordStaging(doc: Y.Doc): void {
  recordProposalRequest(doc, REQUEST, {
    source: "outside-agent",
    agent: "Codex",
    pairingId: "pair-1",
    createdAt: "2026-12-17T00:00:00.000Z",
    staging: true,
  });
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

/** The paragraphs with words in them: an empty paragraph left by Undo is one Backspace away. */
const wordsOf = (editor: Editor) => paragraphsOf(editor).filter((text) => text !== "");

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
  if (found < 0) {
    throw new Error(`Needle "${needle}" not found in "${paragraphsOf(editor).join("\n")}"`);
  }
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
  return found;
}

function selectWord(editor: Editor, word: string): void {
  const from = setCursorAt(editor, word, 0);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, from + word.length)),
  );
}

function selectBetween(
  editor: Editor,
  startNeedle: string,
  startOffset: number,
  endNeedle: string,
  endOffset: number,
): void {
  const from = setCursorAt(editor, startNeedle, startOffset);
  const to = setCursorAt(editor, endNeedle, endOffset);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

function stopCapturing(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
}

/** One step of the User's: a fresh Undo step around `edit`. */
function step(editor: Editor, edit: () => void): void {
  stopCapturing(editor);
  edit();
  stopCapturing(editor);
}

interface UndoHarness {
  coreBlocks: Y.XmlFragment;
  editors: Editor[];
  editor: Editor;
  sync(): void;
  /** The core's rollback of the staged writing on Stop, as it reaches every open editor. */
  rollback(): void;
  /** An Accept of the staged writing made elsewhere, as it reaches every open editor. */
  acceptElsewhere(): void;
  destroy(): void;
}

function createUndoHarness(
  setupInitial: (blocks: Y.XmlFragment) => void,
  stageWriting: (blocks: Y.XmlFragment) => void,
  windowCount = 1,
  /** The first window gets the writing only with the next sync, with what came after it. */
  late = false,
  /** Drawn in a page, so plugin views run as in the app. */
  mounted = false,
): UndoHarness {
  const core = new Y.Doc();
  const coreBlocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => setupInitial(coreBlocks));

  const docs: Y.Doc[] = [];
  const editors: Editor[] = [];
  for (let i = 0; i < windowCount; i++) {
    const d = new Y.Doc();
    Y.applyUpdate(d, Y.encodeStateAsUpdate(core), "from-core");
    docs.push(d);
    editors.push(boundEditorTo(d, [ProposalReview, MyNotesHistory], mounted));
  }

  const toEditors = (to = docs) => {
    const state = Y.encodeStateAsUpdate(core);
    for (const d of to) Y.applyUpdate(d, state, "from-core");
  };
  const sync = () => {
    for (const d of docs)
      Y.applyUpdate(core, Y.encodeStateAsUpdate(d, Y.encodeStateVector(core)), "from-editor");
    toEditors();
  };

  // The writing is staged while the Note is open, as in a live Note conversation.
  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => {
    recordStaging(core);
    stageWriting(coreBlocks);
  });
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
  toEditors(late ? docs.slice(1) : docs);

  const decide = (outcome: "accept" | "reject") => {
    sync();
    core.transact(() => {
      resolveProposals(
        coreBlocks,
        (ref) => ref.request === REQUEST,
        outcome,
        undefined,
        outcome === "reject" ? staged : undefined,
      );
    });
    toEditors();
  };

  const editor = editors[0];
  if (!editor) throw new Error("Expected at least one editor");
  return {
    coreBlocks,
    editors,
    editor,
    sync,
    rollback: () => decide("reject"),
    acceptElsewhere: () => decide("accept"),
    destroy: () => {
      for (const each of editors) each.destroy();
      for (const each of docs) each.destroy();
      core.destroy();
    },
  };
}

function expectNoWriting(h: UndoHarness, editor = h.editor): void {
  h.sync();
  expect(paragraphsOf(editor).join("\n")).not.toContain(AI_WORD);
  expect(generatedTextIn(editor)).toBe("");
  expect(pendingProposals(h.coreBlocks)).toEqual([]);
}

const withOpening = (stage: (blocks: Y.XmlFragment) => void, windows = 1, late = false) =>
  createUndoHarness(
    (blocks) => blocks.insert(0, [makeParagraph("p-open", OPENING)]),
    stage,
    windows,
    late,
  );
const stageAiParagraph = (blocks: Y.XmlFragment) => blocks.insert(blocks.length, [aiParagraph()]);

function stageInline(deleteBefore: boolean) {
  return (blocks: Y.XmlFragment) => {
    const paragraph = blocks.get(0);
    const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("Expected XmlText");
    const ref = { id: "prop-inline", request: REQUEST };
    if (deleteBefore) {
      text.format(0, INLINE_BEFORE.length, { [markKeyOf(PROPOSAL_DELETE_MARK, ref.id)]: ref });
    }
    text.insert(INLINE_BEFORE.length, INLINE_AI, {
      [GENERATED_MARK]: {},
      [markKeyOf(PROPOSAL_INSERT_MARK, ref.id)]: ref,
    });
  };
}

const withInline = (deleteBefore: boolean) =>
  createUndoHarness(
    (blocks) => blocks.insert(0, [makeParagraph("p-inline", `${INLINE_BEFORE}${INLINE_AFTER}`)]),
    stageInline(deleteBefore),
  );

describe("Undo after a staged writing is stopped (#4392)", () => {
  // protects=typing inside the stopped writing undoes and redoes only the User's words; fails_when=Undo or Redo brings back the AI's words
  it("type inside the pending paragraph, Stop, then Undo, Redo, Undo", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        setCursorAt(h.editor, AI_WORD);
        typeText(h.editor, USER_INSERT);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);

      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);

      expect(h.editor.commands.redo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);
      expectNoWriting(h);

      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);
    } finally {
      h.destroy();
    }
  });

  // protects=a plugin registered while the Note is open, as a menu does, leaves the stopped writing out of Undo and stops nothing twice; fails_when=Undo brings back the AI's words, or Yjs reports a removed observer
  it("a plugin registered twice while the Note is open, type over an AI word, Stop, then Undo", async () => {
    stubEditorDom();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const h = createUndoHarness(
      (blocks) => blocks.insert(0, [makeParagraph("p-open", OPENING)]),
      stageAiParagraph,
      1,
      false,
      true,
    );
    let errorsSeen: unknown[][] = [];
    try {
      h.editor.registerPlugin(new Plugin({ key: new PluginKey("late-menu") }));
      h.editor.registerPlugin(new Plugin({ key: new PluginKey("late-hint") }));
      await new Promise((settled) => setTimeout(settled, 0));
      step(h.editor, () => {
        selectWord(h.editor, AI_WORD);
        typeText(h.editor, USER_INSERT);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);
      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);
    } finally {
      h.destroy();
      errorsSeen = [...errors.mock.calls];
      errors.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(errorsSeen).toEqual([]);
  });

  // protects=words the editor rewrote under its own client after Enter stay out after Stop; fails_when=Undo brings back the AI word from the split paragraph
  it("Enter inside the writing, type over an AI word in the new line, Stop, then Undo to the start and Redo", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        setCursorAt(h.editor, AI_WORD);
        pressEnter(h.editor);
      });
      step(h.editor, () => {
        selectWord(h.editor, AI_WORD);
        typeText(h.editor, USER_INSERT);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);

      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);
      while (h.editor.commands.undo()) expectNoWriting(h);
      expect(wordsOf(h.editor)).toEqual([OPENING]);

      while (h.editor.commands.redo()) expectNoWriting(h);
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);
    } finally {
      h.destroy();
    }
  });

  // protects=a Backspace that joined the writing into the User's line leaves no Undo step that brings it back; fails_when=Undo stays on or restores the pending paragraph
  it("Backspace joins the writing into the User's line, Stop, then nothing is left to undo", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        setCursorAt(h.editor, AI_BLOCK);
        pressBackspace(h.editor);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expect(yUndoPluginKey.getState(h.editor.state)?.undoManager.canUndo()).toBe(false);
      expect(h.editor.commands.undo()).toBe(false);
      expectNoWriting(h);
    } finally {
      h.destroy();
    }
  });

  // protects=an edit before Stop and one after it undo and redo in order; fails_when=Undo loses the later edit or brings back AI words
  it("edit before Stop and after it, then Undo twice and Redo twice", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        setCursorAt(h.editor, AI_WORD);
        typeText(h.editor, USER_INSERT);
      });
      h.rollback();
      step(h.editor, () => {
        setCursorAt(h.editor, USER_INSERT, USER_INSERT.length);
        typeText(h.editor, USER_AFTER);
      });
      expect(wordsOf(h.editor)).toEqual([OPENING, `${USER_INSERT}${USER_AFTER}`]);

      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);
      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);

      expect(h.editor.commands.redo()).toBe(true);
      expect(h.editor.commands.redo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING, `${USER_INSERT}${USER_AFTER}`]);
      expectNoWriting(h);
    } finally {
      h.destroy();
    }
  });

  // protects=an AI word the User typed over in a pending paragraph stays out after Stop; fails_when=Undo brings the AI word back as plain text
  it("type over an AI word in the pending paragraph, Stop, then Undo, Redo, Undo", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        selectWord(h.editor, AI_WORD);
        typeText(h.editor, USER_INSERT);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);

      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);
      expect(h.editor.commands.redo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING, USER_INSERT]);
      expectNoWriting(h);
      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);
    } finally {
      h.destroy();
    }
  });

  // protects=an AI word inside the User's own line that the User typed over stays out after Stop; fails_when=Undo brings the inline AI word back
  it("type over an AI word added inside the User's line, Stop, then Undo and Redo", () => {
    const h = withInline(false);
    try {
      step(h.editor, () => {
        selectWord(h.editor, INLINE_AI_WORD);
        typeText(h.editor, INLINE_REPLACE);
      });
      h.rollback();
      expect(paragraphsOf(h.editor).join("\n")).toContain(INLINE_REPLACE);

      expect(h.editor.commands.undo()).toBe(true);
      expect(paragraphsOf(h.editor)).toEqual([`${INLINE_BEFORE}${INLINE_AFTER}`]);
      expectNoWriting(h);
      expect(h.editor.commands.redo()).toBe(true);
      expect(paragraphsOf(h.editor).join("\n")).toContain(INLINE_REPLACE);
      expect(paragraphsOf(h.editor).join("\n")).not.toContain(INLINE_AI_WORD);
      expect(generatedTextIn(h.editor)).toBe("");
    } finally {
      h.destroy();
    }
  });

  // protects=the User's words deleted by an edit across lines, or across an inline replacement, come back by Undo after Stop; fails_when=Undo loses the User's words or brings back AI words
  it("an edit across the User's line and the writing, Stop, then Undo gives back the User's line", () => {
    const cross = withOpening(stageAiParagraph);
    try {
      step(cross.editor, () => {
        selectBetween(cross.editor, OPENING, 2, AI_BLOCK, 2);
        typeText(cross.editor, USER_INSERT);
      });
      cross.rollback();
      expect(wordsOf(cross.editor)).toEqual([`${OPENING.slice(0, 2)}${USER_INSERT}`]);

      expect(cross.editor.commands.undo()).toBe(true);
      expect(wordsOf(cross.editor)).toEqual([OPENING]);
      expectNoWriting(cross);
    } finally {
      cross.destroy();
    }

    const inline = withInline(true);
    try {
      step(inline.editor, () => {
        selectBetween(inline.editor, INLINE_BEFORE, 1, INLINE_AI, INLINE_AI_WORD.length);
        typeText(inline.editor, INLINE_REPLACE);
      });
      inline.rollback();

      expect(inline.editor.commands.undo()).toBe(true);
      expect(paragraphsOf(inline.editor)).toEqual([`${INLINE_BEFORE}${INLINE_AFTER}`]);
      expectNoWriting(inline);
    } finally {
      inline.destroy();
    }
  });

  // protects=a pending paragraph the User deleted whole before Stop never comes back, even with no rollback to arrive; fails_when=Undo restores the pending paragraph
  it("delete the whole pending paragraph, Stop, then Undo has nothing to bring back", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        selectBetween(h.editor, OPENING, OPENING.length, AI_BLOCK, AI_BLOCK.length);
        pressBackspace(h.editor);
      });
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      h.rollback();
      expect(h.editor.commands.undo()).toBe(false);
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expectNoWriting(h);
    } finally {
      h.destroy();
    }
  });

  // protects=in two open windows each window's Undo takes out only its own words and no AI word returns; fails_when=one window's Undo drops the other's words or brings back AI words
  it("two windows type into one writing, Stop, then each window undoes its own words", () => {
    const h = withOpening(stageAiParagraph, 2);
    const [first, second] = h.editors;
    if (!first || !second) throw new Error("Expected two editors");
    try {
      step(first, () => {
        selectWord(first, AI_WORD);
        typeText(first, USER_INSERT);
      });
      h.sync();
      step(second, () => {
        setCursorAt(second, AI_BLOCK.slice(-2), 2);
        typeText(second, USER_AFTER);
      });
      h.rollback();
      expect(wordsOf(first)).toEqual([OPENING, `${USER_INSERT}${USER_AFTER}`]);

      expect(first.commands.undo()).toBe(true);
      expectNoWriting(h, first);
      expect(wordsOf(first)).toEqual([OPENING, USER_AFTER]);
      expect(wordsOf(second)).toEqual([OPENING, USER_AFTER]);

      expect(second.commands.undo()).toBe(true);
      expectNoWriting(h, second);
      expect(wordsOf(first)).toEqual([OPENING]);
      expect(wordsOf(second)).toEqual([OPENING]);
    } finally {
      h.destroy();
    }
  });

  // protects=another window's words typed in the writing and reaching this window with it are the User's, not the writing's; fails_when=they keep Stop from clearing the Undo, or Stop takes the Undo of their deletion away
  describe("another window's words arriving with the writing", () => {
    const typedElsewhere = () => {
      const h = withOpening(stageAiParagraph, 2, true);
      const [late, other] = h.editors;
      if (!late || !other) throw new Error("Expected two editors");
      setCursorAt(other, AI_BLOCK.slice(-2), 2);
      typeText(other, USER_AFTER);
      h.sync();
      return { h, late };
    };

    it("this window types over an AI word, Stop: Undo never brings the word back", () => {
      const { h, late } = typedElsewhere();
      try {
        step(late, () => {
          selectWord(late, AI_WORD);
          typeText(late, USER_INSERT);
        });
        h.rollback();
        expect(wordsOf(late)).toEqual([OPENING, `${USER_INSERT}${USER_AFTER}`]);
        expect(late.commands.undo()).toBe(true);
        expectNoWriting(h, late);
        expect(wordsOf(late)).toEqual([OPENING, USER_AFTER]);
      } finally {
        h.destroy();
      }
    });

    it("this window deletes them, Stop: Undo gives them back", () => {
      const { h, late } = typedElsewhere();
      try {
        step(late, () => {
          setCursorAt(late, AI_WORD, 0);
          typeText(late, USER_INSERT);
        });
        step(late, () => {
          selectWord(late, USER_AFTER);
          pressBackspace(late);
        });
        h.rollback();
        expect(wordsOf(late)).toEqual([OPENING, USER_INSERT]);
        expect(late.commands.undo()).toBe(true);
        expectNoWriting(h, late);
        expect(wordsOf(late)).toEqual([OPENING, `${USER_INSERT}${USER_AFTER}`]);
      } finally {
        h.destroy();
      }
    });
  });

  // protects=words of the User's that reach the editor in the same update as the writing are not the writing's; fails_when=Stop takes the Undo of their deletion away
  it("a paragraph of the User's arriving with the writing, deleted, then Stop: Undo gives it back", () => {
    const h = withOpening((blocks) => {
      blocks.insert(1, [makeParagraph("p-other", "Other line.")]);
      stageAiParagraph(blocks);
    });
    try {
      step(h.editor, () => {
        selectWord(h.editor, "Other line.");
        pressBackspace(h.editor);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([OPENING]);
      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING, "Other line."]);
      expectNoWriting(h);
    } finally {
      h.destroy();
    }
  });

  // protects=AI words accepted earlier that the User moves and deletes elsewhere while a writing waits still come back by Undo after Stop; fails_when=Stop takes them for the writing's copies
  it("accepted AI words joined into the User's line and deleted, then Stop: Undo gives them back", () => {
    const h = createUndoHarness(
      (blocks) =>
        blocks.insert(0, [
          makeParagraph("p-open", OPENING),
          makeParagraph("p-accepted", "Accepted words.", { generated: true }),
        ]),
      stageAiParagraph,
    );
    try {
      step(h.editor, () => {
        setCursorAt(h.editor, "Accepted words.");
        pressBackspace(h.editor);
      });
      step(h.editor, () => {
        selectWord(h.editor, "Accepted");
        pressBackspace(h.editor);
      });
      h.rollback();
      expect(wordsOf(h.editor)).toEqual([`${OPENING} words.`]);
      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([`${OPENING}Accepted words.`]);
    } finally {
      h.destroy();
    }
  });

  // protects=an accepted writing is the User's, so the AI word they typed over comes back by Undo; fails_when=an Accept is taken for a Stop
  it("type over an AI word, the writing is accepted, then Undo brings the accepted word back", () => {
    const h = withOpening(stageAiParagraph);
    try {
      step(h.editor, () => {
        selectWord(h.editor, AI_WORD);
        typeText(h.editor, USER_INSERT);
      });
      h.acceptElsewhere();
      expect(pendingProposals(h.coreBlocks)).toEqual([]);

      expect(h.editor.commands.undo()).toBe(true);
      expect(wordsOf(h.editor)).toEqual([OPENING, AI_BLOCK]);
    } finally {
      h.destroy();
    }
  });

  // protects=edits made before the writing, previously accepted AI words and an ordinary Reject undo as ever; fails_when=the cleanup takes out more than the stopped writing
  it("edits before the writing, accepted AI words and an ordinary Reject still undo", () => {
    const acceptedWord = "ACCEPTED_AI";
    const userBefore = " User pre-note.";
    const h = createUndoHarness(
      (blocks) => {
        blocks.insert(0, [makeParagraph("p-open", `${OPENING} `)]);
        const paragraph = blocks.get(0);
        const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
        if (!(text instanceof Y.XmlText)) throw new Error("Expected XmlText");
        text.insert(OPENING.length + 1, acceptedWord, { [GENERATED_MARK]: {} });
      },
      () => {},
    );
    const { editor } = h;
    try {
      step(editor, () => {
        selectWord(editor, acceptedWord);
        pressBackspace(editor);
      });
      step(editor, () => {
        setCursorAt(editor, OPENING, OPENING.length);
        typeText(editor, userBefore);
      });
      h.sync();
      const core = h.coreBlocks.doc;
      if (!core) throw new Error("Expected the core's document");
      const before = Y.decodeStateVector(Y.encodeStateVector(core));
      core.transact(() => {
        recordStaging(core);
        stageAiParagraph(h.coreBlocks);
      });
      const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
      h.sync();
      step(editor, () => {
        selectWord(editor, AI_WORD);
        typeText(editor, USER_INSERT);
      });
      h.sync();
      core.transact(() => {
        resolveProposals(
          h.coreBlocks,
          (ref) => ref.request === REQUEST,
          "reject",
          undefined,
          staged,
        );
      });
      h.sync();

      expect(editor.commands.undo()).toBe(true);
      expect(wordsOf(editor)).toEqual([`${OPENING}${userBefore} `]);
      expect(generatedTextIn(editor)).toBe("");
      expect(editor.commands.undo()).toBe(true);
      expect(wordsOf(editor)).toEqual([`${OPENING} `]);
      expect(editor.commands.undo()).toBe(true);
      expect(wordsOf(editor)).toEqual([`${OPENING} ${acceptedWord}`]);
      expect(generatedTextIn(editor)).toBe(acceptedWord);

      const normal = "req-normal-review";
      core.transact(() => {
        h.coreBlocks.insert(h.coreBlocks.length, [
          makeParagraph("p-normal", AI_BLOCK, {
            generated: true,
            proposalId: "prop-normal",
            request: normal,
          }),
        ]);
      });
      h.sync();
      expect(pendingProposals(h.coreBlocks)).toHaveLength(1);
      resolveInEditor(editor, new Set(["prop-normal"]), "reject");
      h.sync();
      expect(pendingProposals(h.coreBlocks)).toHaveLength(0);
      expect(editor.commands.undo()).toBe(true);
      h.sync();
      expect(pendingProposals(h.coreBlocks)).toHaveLength(1);
    } finally {
      h.destroy();
    }
  });
});
