import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import {
  ChangeCardMarks,
  changeCardMarksKey,
  groupChangeCardsIn,
  selectedCardIdsIn,
  setSelectedCardIds,
  setShortcutTargetIds,
  setSteppedCardIds,
  shortcutProposalIdsIn,
  shortcutTargetIdsIn,
} from "../../src/renderer/src/editor/changeCardDecorations";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  ProposalReview,
  pendingIn,
  proposalReviewKey,
} from "../../src/renderer/src/editor/proposalReview";
import { APPLIED_CHANGE_KEY } from "../../src/shared/appliedChangeRecord";

beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.assign(globalThis, {
    window: document.defaultView,
    document,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
  });
});

function openEditor(doc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
      ChangeCardMarks,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => editor.destroy());
  return editor;
}

function remoteBlockAndSettingsUpdate(
  doc: Y.Doc,
  text: string,
  blockId: string,
  settingsPatch: Record<string, unknown>,
): Uint8Array {
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  remote.transact(() => {
    const blocks = remote.getXmlFragment(MIND_CONTENT_FIELD);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, blockId);
    const content = new Y.XmlText();
    content.insert(0, text);
    paragraph.insert(0, [content]);
    blocks.insert(blocks.length, [paragraph]);
    const settings = remote.getMap<unknown>(MIND_SETTINGS_FIELD);
    for (const [key, value] of Object.entries(settingsPatch)) {
      settings.set(key, value);
    }
  });
  const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
  remote.destroy();
  return update;
}

describe("ChangeCardMarks with Yjs updates", () => {
  test("preserves blocks added alongside non-change settings in one Yjs update", async () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);

    const update = remoteBlockAndSettingsUpdate(doc, "Kept meeting brief", "brief-1", {
      meetingBriefDismissed: true,
    });
    Y.applyUpdate(doc, update, "remote");
    await Promise.resolve();

    expect(editor.getText()).toContain("Kept meeting brief");
    expect(doc.getXmlFragment(MIND_CONTENT_FIELD).toJSON()).toContain("Kept meeting brief");
  });

  test("preserves blocks and refreshes decorations when appliedChange arrives with blocks in one Yjs update", async () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);

    const update = remoteBlockAndSettingsUpdate(doc, "Added from answer", "answer-1", {
      [APPLIED_CHANGE_KEY]: {
        id: "change-1",
        agent: null,
        appliedAt: "2026-12-07T00:00:00.000Z",
        blockIds: ["answer-1"],
        changed: 0,
        added: 1,
        tables: 0,
        checkpointId: null,
      },
    });
    Y.applyUpdate(doc, update, "remote");
    await Promise.resolve();

    expect(editor.getText()).toContain("Added from answer");
    expect(doc.getXmlFragment(MIND_CONTENT_FIELD).toJSON()).toContain("Added from answer");
    const decorations = changeCardMarksKey.getState(editor.state)?.decorations;
    expect(decorations?.find().length).toBeGreaterThan(0);
  });

  test("refreshes decorations on a microtask when appliedChange arrives with no block change", async () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);

    const blockUpdate = remoteBlockAndSettingsUpdate(doc, "Existing sentence", "existing-1", {});
    Y.applyUpdate(doc, blockUpdate, "remote");
    await Promise.resolve();
    expect(changeCardMarksKey.getState(editor.state)?.decorations.find()).toHaveLength(0);

    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.transact(() => {
      remote.getMap<unknown>(MIND_SETTINGS_FIELD).set(APPLIED_CHANGE_KEY, {
        id: "change-2",
        agent: null,
        appliedAt: "2026-12-07T00:00:00.000Z",
        blockIds: ["existing-1"],
        changed: 1,
        added: 0,
        tables: 0,
        checkpointId: null,
      });
    });
    const settingsOnly = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
    remote.destroy();

    Y.applyUpdate(doc, settingsOnly, "remote");
    expect(changeCardMarksKey.getState(editor.state)?.decorations.find()).toHaveLength(0);

    await Promise.resolve();
    expect(changeCardMarksKey.getState(editor.state)?.decorations.find()).toHaveLength(1);
    expect(editor.getText()).toContain("Existing sentence");
  });

  test("marks a stepped proposal with proposal-current without touching selection", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");
    const insertTr = editor.state.tr
      .insertText("Original ")
      .insert(
        10,
        editor.schema.text("revised words", [
          insertMark.create({ id: "prop-1", request: "req-1" }),
        ]),
      );
    editor.view.dispatch(insertTr.setSelection(TextSelection.create(insertTr.doc, 1)));
    expect(pendingIn(editor.state)).toHaveLength(1);
    expect(editor.view.dom.querySelectorAll(".proposal-current")).toHaveLength(0);
    setSteppedCardIds(editor, ["prop-1"]);
    expect(editor.view.dom.querySelectorAll(".proposal-current").length).toBeGreaterThan(0);
    expect(editor.state.selection.from).toBe(1);
    setSteppedCardIds(editor, []);
    expect(editor.view.dom.querySelectorAll(".proposal-current")).toHaveLength(0);
  });

  // protects=at a shared boundary only one change is drawn `.proposal-current` and targeted by keyboard shortcuts — matching selectedIds, steppedIds, shortcutTargetIds (surviving foot-bar hide), or the first card on hand-placed caret — while non-empty range selections still resolve every touched proposal (#4243); fails_when=two adjacent changes look current at once, clearing steppedIds drops shortcutTargetIds, or a hand-placed boundary caret resolves both adjacent changes
  test("highlights and targets only one change at a shared boundary across stepped, hidden-bar, and hand-placed caret states", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");
    const tr = editor.state.tr
      .insert(1, editor.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]))
      .insert(7, editor.schema.text("CCC", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 4)));

    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);

    // 1. Hand-placed caret at A|B: only A is drawn current and targeted by shortcut.
    expect(currentTexts()).toEqual(["AAA"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a"]);

    // 2. Hand-placed caret at B|C: only B is drawn current and targeted by shortcut.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7)));
    expect(currentTexts()).toEqual(["BBB"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["b"]);

    // 3. Explicit selectedIds alone at B|C narrows to C (wide margin card click / Undo).
    setSelectedCardIds(editor, ["c"]);
    expect(currentTexts()).toEqual(["CCC"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);
    setSelectedCardIds(editor, []);

    // 4. Explicit steppedIds alone at B|C narrows to C (narrow foot bar step).
    setSteppedCardIds(editor, ["c"]);
    expect(currentTexts()).toEqual(["CCC"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);

    // 5. Narrow foot bar hides with shortcutTargetIds pinned -> steppedIds clears, shortcutTargetIds keeps ONLY C current & targeted.
    setShortcutTargetIds(editor, ["c"]);
    setSteppedCardIds(editor, []);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["c"]);
    expect(currentTexts()).toEqual(["CCC"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);

    // 5. User moves caret away -> shortcutTargetIds clears automatically.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)));
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual([]);
    expect(currentTexts()).toEqual(["AAA"]);

    // 6. Non-empty range selection across A and B still targets both (range review).
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2, 6)),
    );
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a", "b"]);
  });

  // protects=a remote Yjs update (whose restoreRelativeSelection dispatches tr.setSelection with isChangeOrigin) keeps wide selectedIds and shortcutTargetIds on the narrowed boundary change (#4243); fails_when=a remote edit clears selectedIds/shortcutTargetIds and flips current and Cmd+Enter onto the preceding adjacent change
  test("a remote plain-text Yjs update keeps wide selectedIds, shortcutTargetIds, and current highlight at a shared boundary", async () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");
    const tr = editor.state.tr
      .insert(1, editor.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]))
      .insert(7, editor.schema.text("CCC", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 7)));
    setSelectedCardIds(editor, ["c"]);
    setShortcutTargetIds(editor, ["c"]);

    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);
    expect(currentTexts()).toEqual(["CCC"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);

    const update = remoteBlockAndSettingsUpdate(doc, "Typed in another window", "far", {});
    Y.applyUpdate(doc, update, "remote");
    await Promise.resolve();

    expect([...selectedCardIdsIn(editor.state)]).toEqual(["c"]);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["c"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);
    expect(currentTexts()).toEqual(["CCC"]);
  });

  // protects=in narrow mode with the foot bar hidden ([Word][!] touching after rejecting the middle change), a remote Yjs update keeps shortcutTargetIds and current highlight on "!" instead of flipping to "Word" (#4243); fails_when=remote Yjs sync clears shortcutTargetIds and makes "Word" current
  test("a remote plain-text Yjs update keeps narrow hidden-bar shortcutTargetIds and current highlight at a boundary", async () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");
    const tr = editor.state.tr
      .insert(
        1,
        editor.schema.text("Word", [insertMark.create({ id: "word:1", request: "req-word" })]),
      )
      .insert(5, editor.schema.text("!", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 5)));
    setSteppedCardIds(editor, ["c"]);
    setShortcutTargetIds(editor, ["c"]);
    setSteppedCardIds(editor, []);

    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);
    expect(currentTexts()).toEqual(["!"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);

    const update = remoteBlockAndSettingsUpdate(doc, "Typed in another window", "far-narrow", {});
    Y.applyUpdate(doc, update, "remote");
    await Promise.resolve();

    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["c"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);
    expect(currentTexts()).toEqual(["!"]);
  });

  // protects=selecting from inside change A to inside change C draws every change Accept/Reject will resolve as `.proposal-current`, whole, in both wide and narrow stepped states (#4263); fails_when=only the first change or the stepped card is highlighted while shortcuts target all touched changes
  test("a selection across several changes highlights every change the shortcut will resolve, whole (#4263)", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const deleteMark = editor.schema.marks.proposalDelete;
    const insertMark = editor.schema.marks.proposalInsert;
    if (!deleteMark || !insertMark) throw new Error("proposal marks missing");

    const tr = editor.state.tr
      .insert(1, editor.schema.text("oldA", [deleteMark.create({ id: "a", request: "req-a" })]))
      .insert(5, editor.schema.text("newA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insertText(" mid ")
      .insert(14, editor.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]))
      .insertText(" end ")
      .insert(22, editor.schema.text("oldC", [deleteMark.create({ id: "c", request: "req-c" })]))
      .insert(26, editor.schema.text("newC", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 6, 28)));

    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);

    // Wide (no steppedIds): selection from inside newA to inside newC highlights A, B, and C whole.
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a", "b", "c"]);
    expect(currentTexts()).toEqual(["oldA", "newA", "BBB", "oldC", "newC"]);

    // Narrow (steppedIds pinned to a single card): range selection still highlights all touched changes whole.
    setSteppedCardIds(editor, ["a"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a", "b", "c"]);
    expect(currentTexts()).toEqual(["oldA", "newA", "BBB", "oldC", "newC"]);
  });

  // protects=a further change from the same request arriving next to the card under review becomes its own card instead of expanding the card being decided on (#4263); fails_when=groupChangeCards merges the arriving change into the card under review so highlight and Accept expand to include it
  test("a further change from the same request arriving next to the card under review stays on its own card (#4263)", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposal marks missing");

    // First change `p1` arrives and is placed under review (caret inside `p1`).
    const tr = editor.state.tr
      .insert(
        1,
        editor.schema.text("First change.", [insertMark.create({ id: "p1", request: "req-1" })]),
      )
      .insertText(" ", 14);
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 4)));

    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);
    expect(currentTexts()).toEqual(["First change."]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["p1"]);

    // Second change `p2` from the SAME request arrives next to `p1` in the same paragraph via Yjs.
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.transact(() => {
      const blocks = remote.getXmlFragment(MIND_CONTENT_FIELD);
      const para = blocks.get(0);
      if (para instanceof Y.XmlElement) {
        const text = para.get(0);
        if (text instanceof Y.XmlText) {
          text.insert(text.length, "Second change.", {
            [PROPOSAL_INSERT_MARK]: { id: "p2", request: "req-1" },
          });
        }
      }
    });
    const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
    remote.destroy();
    Y.applyUpdate(doc, update, "remote");

    // The card under review (`p1`) keeps its exact extent; `p2` is NOT highlighted or targeted by Accept.
    expect(pendingIn(editor.state).map((p) => [p.id, p.request])).toEqual([
      ["p1", "req-1"],
      ["p2", "req-1"],
    ]);
    expect(groupChangeCardsIn(editor.state).map((c) => c.ids)).toEqual([["p1"], ["p2"]]);
    expect(currentTexts()).toEqual(["First change."]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["p1"]);

    // Third change `p0` arriving immediately BEFORE `p1` (while caret is inside `p1`) also stays
    // separate and never steals the highlight or shortcut target from `p1`.
    const remoteBefore = new Y.Doc();
    Y.applyUpdate(remoteBefore, Y.encodeStateAsUpdate(doc));
    remoteBefore.transact(() => {
      const blocks = remoteBefore.getXmlFragment(MIND_CONTENT_FIELD);
      const para = blocks.get(0);
      if (para instanceof Y.XmlElement) {
        const text = para.get(0);
        if (text instanceof Y.XmlText) {
          text.insert(0, "Before. ", {
            [PROPOSAL_INSERT_MARK]: { id: "p0", request: "req-1" },
          });
        }
      }
    });
    const updateBefore = Y.encodeStateAsUpdate(remoteBefore, Y.encodeStateVector(doc));
    remoteBefore.destroy();
    Y.applyUpdate(doc, updateBefore, "remote");
    expect(groupChangeCardsIn(editor.state).map((c) => c.ids)).toEqual([["p0"], ["p1"], ["p2"]]);
    expect(currentTexts()).toEqual(["First change."]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["p1"]);

    // Even if the User later moves the caret to `p0`, `p1` and `p2` stay separate cards.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3)));
    expect(groupChangeCardsIn(editor.state).map((c) => c.ids)).toEqual([["p0"], ["p1"], ["p2"]]);
  });

  // protects=hovering a margin card or reviewing a whole-block card keeps its extent when a further same-request change arrives next to it, while an unreviewed card still groups normally (#4263); fails_when=hovered or whole-block card absorbs the newly arriving block or unreviewed cards stop grouping
  test("whole-block and hovered cards keep their extent on same-request arrival; unreviewed cards still group (#4263)", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);

    const addRemoteBlock = (
      blockId: string,
      text: string,
      proposal?: { id: string; request: string },
    ) => {
      const remote = new Y.Doc();
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
      remote.transact(() => {
        const blocks = remote.getXmlFragment(MIND_CONTENT_FIELD);
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, blockId);
        if (proposal) {
          (paragraph as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
            PROPOSAL_ATTRIBUTE,
            {
              id: proposal.id,
              request: proposal.request,
              kind: "insert",
            },
          );
        }
        const content = new Y.XmlText();
        content.insert(0, text);
        paragraph.insert(0, [content]);
        blocks.insert(blocks.length, [paragraph]);
      });
      const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
      remote.destroy();
      Y.applyUpdate(doc, update, "remote");
    };

    // Unreviewed case: caret stays in paragraph 0 (plain text); b1 then b2 arrive from same request -> merge.
    addRemoteBlock("b-plain", "Plain opening.");
    addRemoteBlock("b-1", "Block one.", { id: "b1", request: "req-block" });
    expect(groupChangeCardsIn(editor.state).map((c) => c.ids)).toEqual([["b1"]]);
    addRemoteBlock("b-2", "Block two.", { id: "b2", request: "req-block" });
    expect(groupChangeCardsIn(editor.state).map((c) => c.ids)).toEqual([["b1", "b2"]]);

    // Now hover the card (`b1`/`b2`) while caret is still outside: a third adjacent block `b3` arrives ->
    // `b1`+`b2` keep their extent together, and `b3` becomes its own card!
    editor.view.dispatch(editor.state.tr.setMeta(proposalReviewKey, { hovered: "b1" }));
    expect(proposalReviewKey.getState(editor.state)?.hovered).toBe("b1");
    expect([...(changeCardMarksKey.getState(editor.state)?.lockedIds ?? [])]).toEqual(["b1", "b2"]);
    addRemoteBlock("b-3", "Block three.", { id: "b3", request: "req-block" });
    expect(groupChangeCardsIn(editor.state).map((c) => c.ids)).toEqual([["b1", "b2"], ["b3"]]);
  });
});
