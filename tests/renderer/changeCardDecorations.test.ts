import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import {
  ChangeCardMarks,
  changeCardMarksKey,
  setShortcutTargetIds,
  setSteppedCardIds,
  shortcutProposalIdsIn,
  shortcutTargetIdsIn,
} from "../../src/renderer/src/editor/changeCardDecorations";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview, pendingIn } from "../../src/renderer/src/editor/proposalReview";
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

  // protects=shortcutTargetIds stays pinned to the advanced Change Card even when the narrow foot bar hides and clears steppedIds, and clears as soon as the User moves the selection away (#4243); fails_when=clearing steppedIds drops shortcutTargetIds or moving selection leaves a stale shortcutTargetIds behind
  test("keeps shortcutTargetIds across foot-bar steppedIds clearing and clears it on selection movement", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");
    const tr = editor.state.tr
      .insert(1, editor.schema.text("Word", [insertMark.create({ id: "w", request: "req-w" })]))
      .insert(5, editor.schema.text("!", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 5)));

    setSteppedCardIds(editor, ["c"]);
    setShortcutTargetIds(editor, ["c"]);
    // Narrow foot bar hides (only 1 AI card remains next to a Word change) -> steppedIds clears.
    setSteppedCardIds(editor, []);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["c"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);

    // User moves selection away -> shortcutTargetIds clears automatically.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)));
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual([]);
    // Moving back to the shared boundary without a focused card targets both boundary proposals.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 5)));
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["w", "c"]);
  });
});
