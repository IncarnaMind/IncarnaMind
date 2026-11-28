import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment, ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  helpersOf,
  LIBRARY_ATTRIBUTES_TO_MARKS,
  LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE,
  LIBRARY_RECOVER_SELECTION_ENDPOINT,
  LIBRARY_UNDO_VIEW,
  libraryIsMisresolvedTextPosition,
  libraryMarksToAttributes,
  libraryUpdateYText,
  PATCHED_UNDO_VIEW,
  partsOf,
  patchBuild,
  patchedIsMisresolvedTextPosition,
  patchedUpdateYText,
  replacementsOf,
  VERSION,
} from "../../patches/y-tiptap.mjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { stubEditorDom } from "../helpers/editorDom";

/*
 * patches/y-tiptap.mjs, run at install, sets our functions in both builds of the editor's Yjs
 * sync: the format step that keeps an edit off marks it didn't change (#2988), the two that keep
 * each check under a key of its own (#2996), the undo plugin's view so a history a tab keeps
 * outlives each editor (#3115), and selection recovery so in-place remote edits keep Yjs's mapped
 * caret instead of overwriting it with the stale pre-edit offset (#3839). It stops the install for
 * a build it doesn't know.
 */

const root = join(__dirname, "..", "..");
const formatSource = readFileSync(join(root, "patches", "y-tiptap", "formatChanges.mjs"), "utf8");
const marksSource = readFileSync(join(root, "patches", "y-tiptap", "marks.mjs"), "utf8");
const selectionSource = readFileSync(
  join(root, "patches", "y-tiptap", "selectionRecovery.mjs"),
  "utf8",
);
const parts = partsOf(formatSource, marksSource, selectionSource);
const library = join(root, "node_modules", "@tiptap", "y-tiptap");

/** A build as the package ships it: the ES one calls the diff, lib0's map and Yjs by name. */
const build = (diff = "simpleDiff", map = "map", y = "Y") =>
  [
    "import * as Y from 'yjs';",
    "",
    LIBRARY_RECOVER_SELECTION_ENDPOINT,
    libraryUpdateYText(diff),
    LIBRARY_ATTRIBUTES_TO_MARKS,
    libraryMarksToAttributes(map),
    libraryIsMisresolvedTextPosition(y),
    LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE,
    LIBRARY_UNDO_VIEW,
    "const hashedMarkNameRegex = 1;",
    "",
  ].join("\n");

describe("each build the package ships", () => {
  test.each([
    ["the ES build", "simpleDiff", "map", "Y"],
    ["the CommonJS build", "diff.simpleDiff", "map__namespace", "Y__namespace"],
  ])("%s gets each of our functions in place of the library's, once", (_, diff, map, y) => {
    const patched = patchBuild(build(diff, map, y), parts);
    expect(patched.status).toBe("patched");
    expect(patched.text).toContain(patchedUpdateYText(diff, parts.format));
    expect(patched.text).toContain(parts.attributesToMarks);
    expect(patched.text).toContain(parts.marksToAttributes);
    expect(patched.text).toContain(parts.recoverSelectionEndpoint);
    expect(patched.text).toContain(parts.isMisresolvedAfterStructuralChange);
    expect(patched.text).toContain(
      patchedIsMisresolvedTextPosition(y, parts.hasDeletedYjsAncestor),
    );
    expect(patched.text).not.toContain(libraryUpdateYText(diff));
    expect(patched.text).not.toContain(LIBRARY_ATTRIBUTES_TO_MARKS);
    expect(patched.text).not.toContain(libraryMarksToAttributes(map));
    expect(patched.text).not.toContain(LIBRARY_RECOVER_SELECTION_ENDPOINT);
    expect(patched.text).not.toContain(LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE);
    expect(patched.text).not.toContain(libraryIsMisresolvedTextPosition(y));
    expect(patched.text).toContain(PATCHED_UNDO_VIEW);
    expect(patched.text).not.toContain(LIBRARY_UNDO_VIEW);
    expect(patched.text).toMatch(/^import \* as Y from 'yjs';/);
    expect(patched.text).toMatch(/const hashedMarkNameRegex = 1;\n$/);
    expect(patchBuild(patched.text, parts)).toEqual({ status: "already", text: patched.text });
  });

  test("a build patched for #2988 only gets #2996, #3115 and #3839", () => {
    const earlier = build().replace(
      libraryUpdateYText("simpleDiff"),
      patchedUpdateYText("simpleDiff", parts.format),
    );
    const patched = patchBuild(earlier, parts);
    expect(patched.status).toBe("patched");
    expect(patched.text).toContain(parts.attributesToMarks);
    expect(patched.text).toContain(parts.marksToAttributes);
    expect(patched.text).toContain(parts.recoverSelectionEndpoint);
    expect(patched.text.match(/const formatChanges = /g)).toHaveLength(1);
  });

  test("a build patched for #2988, #2996 and #3115 only gets #3839's selection recovery", () => {
    const earlier = build()
      .replace(libraryUpdateYText("simpleDiff"), patchedUpdateYText("simpleDiff", parts.format))
      .replace(LIBRARY_ATTRIBUTES_TO_MARKS, parts.attributesToMarks)
      .replace(libraryMarksToAttributes("map"), parts.marksToAttributes)
      .replace(LIBRARY_UNDO_VIEW, PATCHED_UNDO_VIEW);
    const patched = patchBuild(earlier, parts);
    expect(patched.status).toBe("patched");
    expect(patched.text).toBe(
      earlier
        .replace(LIBRARY_RECOVER_SELECTION_ENDPOINT, parts.recoverSelectionEndpoint)
        .replace(
          LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE,
          parts.isMisresolvedAfterStructuralChange,
        )
        .replace(
          libraryIsMisresolvedTextPosition("Y"),
          patchedIsMisresolvedTextPosition("Y", parts.hasDeletedYjsAncestor),
        ),
    );
  });

  test("the undo view ends only a history it made, and takes off only its own listeners", () => {
    expect(PATCHED_UNDO_VIEW).toContain("undoManager.off('stack-item-added', added);");
    expect(PATCHED_UNDO_VIEW).toContain("undoManager.off('stack-item-popped', popped);");
    expect(PATCHED_UNDO_VIEW).toMatch(
      /if \(undoManager\._yTiptapDocDestroyListeners === undefined\) return;\n\s+undoManager\.destroy\(\);\n$/,
    );
    expect(PATCHED_UNDO_VIEW.match(/meta\.(set|get)\(binding\.type/g)).toHaveLength(2);
  });

  test("Windows line endings are matched and kept", () => {
    const crlf = build().replace(/\n/g, "\r\n");
    const patched = patchBuild(crlf, parts);
    expect(patched.status).toBe("patched");
    expect(patched.text).toContain("formatChanges(ytext, content)");
    expect(patched.text).toContain("isSameEditedTextblock");
    expect(patched.text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(patchBuild(patched.text, parts).status).toBe("already");
    expect(
      partsOf(
        formatSource.replace(/\n/g, "\r\n"),
        marksSource.replace(/\n/g, "\r\n"),
        selectionSource.replace(/\n/g, "\r\n"),
      ),
    ).toEqual(parts);
  });

  // Each function's own guard: changed, found twice, or an older form of ours stops the install.
  const cases = replacementsOf(parts).flatMap(({ name, issue, variants }) => {
    const [first] = variants;
    if (!first) return [];
    return [
      [
        `${name} changed`,
        issue,
        build().replace(first.library, first.library.replace("=>", "=> 0 ||")),
      ],
      [`${name} twice`, issue, build() + first.library],
      [
        `an older form of our ${name}`,
        issue,
        build().replace(first.library, `${first.library.split("\n")[0]}\n  return null;\n};\n`),
      ],
    ] as const;
  });
  test.each(cases)("%s stops the install, naming %s", (_, issue, text) => {
    expect(() => patchBuild(text, parts)).toThrow(new RegExp(issue));
  });

  test("the package gets our functions, not exported", () => {
    expect(parts.format).toMatch(/^const formatChanges = \(ytext, content\) => \{/);
    expect(parts.format).toContain("const sameValue = (a, b) => {");
    expect(parts.attributesToMarks).toMatch(/^const attributesToMarks = \(attrs, schema\) => \{/);
    expect(parts.marksToAttributes).toMatch(/^const marksToAttributes = \(marks, meta\) => \{/);
    expect(parts.recoverSelectionEndpoint).toMatch(
      /^const recoverSelectionEndpoint = \(newDoc, oldDoc, oldAbs, resolved\) => \{/,
    );
    expect(parts.isMisresolvedAfterStructuralChange).toMatch(
      /^const isMisresolvedAfterStructuralChange = \(oldDoc, newDoc, oldAbs, resolvedAbs\) => \{/,
    );
    expect(parts.hasDeletedYjsAncestor).toMatch(/^const hasDeletedYjsAncestor = \(type\) => \{/);
    for (const part of Object.values(parts)) expect(part).not.toMatch(/^export /m);
    expect(helpersOf(formatSource)).toBe(parts.format);
  });
});

describe("the installed package", () => {
  const message =
    "y-tiptap isn't patched for #2988, #2996, #3115 and #3839: run npm ci, which runs patches/y-tiptap.mjs.";
  test("is the version the patch is for", () => {
    const { version } = JSON.parse(readFileSync(join(library, "package.json"), "utf8"));
    expect(version).toBe(VERSION);
  });
  test.each(["dist/y-tiptap.js", "dist/y-tiptap.cjs"])("%s already has our functions", (file) => {
    const text = readFileSync(join(library, file), "utf8");
    expect(patchBuild(text, parts).status, message).toBe("already");
  });

  /** How many listeners `of` has for `event`. */
  const listening = (of: object, event: string) =>
    (of as { _observers: Map<string, Set<unknown>> })._observers.get(event)?.size ?? 0;

  /** Writes in the Note as an editor's own change, which its history takes as a step. */
  const typed = (doc: Y.Doc) =>
    doc.transact(() => {
      doc.getXmlFragment(MIND_CONTENT_FIELD).push([new Y.XmlElement("paragraph")]);
    }, ySyncPluginKey);

  // protects=the patched undo view, run in a real editor: an editor with no history of the tab's ends the one the plugin made for it and takes off the doc 'destroy' listener that history left, and an editor given a tab's history leaves it alive, recording, with none of the editor's own listeners left on it (#3115); fails_when=an editor ends a history it was given, leaves one of its listeners on it, or leaves its own history running or listening to the doc; no_claim=the patch's text, which the tests above read.
  test("an editor ends the history it made, and leaves one it was given as it found it", () => {
    stubEditorDom();
    try {
      const doc = new Y.Doc();
      const editorOf = (undoManager?: Y.UndoManager) =>
        new Editor({
          element: document.createElement("div"),
          extensions: [
            ...noteExtensions(),
            Collaboration.configure({
              document: doc,
              field: MIND_CONTENT_FIELD,
              ...(undoManager && { yUndoOptions: { undoManager } }),
            }),
          ],
        });
      const docListeners = listening(doc, "destroy");
      const own = editorOf();
      const made = yUndoPluginKey.getState(own.state)?.undoManager;
      if (!made) throw new Error("The editor has no history.");
      expect(listening(doc, "destroy")).toBeGreaterThan(docListeners);
      own.destroy();
      expect(listening(doc, "destroy")).toBe(docListeners);
      expect(listening(made, "stack-item-added")).toBe(0);
      typed(doc);
      expect(made.undoStack).toHaveLength(0);

      const kept = new Y.UndoManager(doc.getXmlFragment(MIND_CONTENT_FIELD), {
        trackedOrigins: new Set([ySyncPluginKey]),
      });
      const before = ["stack-item-added", "stack-item-popped"].map((event) =>
        listening(kept, event),
      );
      const withKept = listening(doc, "destroy");
      const shown = editorOf(kept);
      expect(yUndoPluginKey.getState(shown.state)?.undoManager).toBe(kept);
      expect(listening(kept, "stack-item-added")).toBeGreaterThan(before[0] ?? 0);
      shown.destroy();
      expect(
        ["stack-item-added", "stack-item-popped"].map((event) => listening(kept, event)),
      ).toEqual(before);
      expect(listening(doc, "destroy")).toBe(withKept);
      typed(doc);
      expect(kept.undoStack).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // protects=patched y-tiptap selection recovery preserves Yjs CRDT cursor tracking during in-place edits (including first-paragraph prefix deletes) while still recovering the cursor after structural delete-and-insert block reorders (#3839); fails_when=in-place edits snap the caret back to stale parentOffset or structural block moves lose the caret
  test("in-place remote edits keep the Yjs-mapped caret while structural block moves still recover it", () => {
    stubEditorDom();
    try {
      // 1. Structural block move (delete + insert with gc: false, as UndoManager holds) still recovers the caret.
      const moveDoc = new Y.Doc({ gc: false });
      const seed = new Editor({ element: null, extensions: noteExtensions() });
      prosemirrorToYXmlFragment(
        seed.schema.nodeFromJSON({
          type: "doc",
          content: [
            { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Alpha." }] },
            {
              type: "paragraph",
              attrs: { id: "p2" },
              content: [{ type: "text", text: "Beta line." }],
            },
          ],
        }),
        moveDoc.getXmlFragment(MIND_CONTENT_FIELD),
      );
      seed.destroy();
      const moveEditor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({ document: moveDoc, field: MIND_CONTENT_FIELD }),
        ],
      });
      // Place caret inside p2 after "Beta" (offset 4).
      const p2Start = moveEditor.state.doc.child(0).nodeSize + 1;
      moveEditor.commands.setTextSelection(p2Start + 4);
      moveDoc.transact(() => {
        const blocks = moveDoc.getXmlFragment(MIND_CONTENT_FIELD);
        const moved = blocks.get(1);
        if (!(moved instanceof Y.XmlElement)) throw new Error("Missing second block.");
        const clone = moved.clone();
        blocks.delete(1, 1);
        blocks.insert(0, [clone]);
      }, Symbol("remote-move"));
      const $afterMove = moveEditor.state.doc.resolve(moveEditor.state.selection.from);
      expect($afterMove.parent.attrs.id).toBe("p2");
      expect($afterMove.parentOffset).toBe(4);
      moveEditor.destroy();
      moveDoc.destroy();

      // 2. Prefix delete in paragraph 0 keeps the caret at offset 0 instead of snapping forward to the stale offset.
      const prefixDoc = new Y.Doc();
      const seed2 = new Editor({ element: null, extensions: noteExtensions() });
      prosemirrorToYXmlFragment(
        seed2.schema.nodeFromJSON({
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { id: "first" },
              content: [{ type: "text", text: "Hello world." }],
            },
          ],
        }),
        prefixDoc.getXmlFragment(MIND_CONTENT_FIELD),
      );
      seed2.destroy();
      const prefixEditor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({ document: prefixDoc, field: MIND_CONTENT_FIELD }),
        ],
      });
      prefixEditor.commands.setTextSelection(1 + 6); // right before "world."
      prefixDoc.transact(() => {
        const p = prefixDoc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
        if (p instanceof Y.XmlElement) {
          const text = p.get(0);
          if (text instanceof Y.XmlText) text.delete(0, 6);
        }
      }, Symbol("remote-delete"));
      expect(prefixEditor.state.selection.from).toBe(1);
      prefixEditor.commands.insertContent("New ");
      expect(prefixEditor.getText()).toBe("New world.");
      prefixEditor.destroy();
      prefixDoc.destroy();

      // 3. Structural block move (gc: false) with caret at offset 0 (relPos.item === null) still
      // detects the deleted ancestor and recovers into the moved block.
      const zeroDoc = new Y.Doc({ gc: false });
      const seed3 = new Editor({ element: null, extensions: noteExtensions() });
      prosemirrorToYXmlFragment(
        seed3.schema.nodeFromJSON({
          type: "doc",
          content: [
            { type: "paragraph", attrs: { id: "z1" }, content: [{ type: "text", text: "First." }] },
            {
              type: "paragraph",
              attrs: { id: "z2" },
              content: [{ type: "text", text: "Second." }],
            },
          ],
        }),
        zeroDoc.getXmlFragment(MIND_CONTENT_FIELD),
      );
      seed3.destroy();
      const zeroEditor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({ document: zeroDoc, field: MIND_CONTENT_FIELD }),
        ],
      });
      const z2Start = zeroEditor.state.doc.child(0).nodeSize + 1;
      zeroEditor.commands.setTextSelection(z2Start);
      zeroDoc.transact(() => {
        const blocks = zeroDoc.getXmlFragment(MIND_CONTENT_FIELD);
        const moved = blocks.get(1);
        if (!(moved instanceof Y.XmlElement)) throw new Error("Missing second block.");
        const clone = moved.clone();
        blocks.delete(1, 1);
        blocks.insert(0, [clone]);
      }, Symbol("remote-move-offset-0"));
      const $afterZeroMove = zeroEditor.state.doc.resolve(zeroEditor.state.selection.from);
      expect($afterZeroMove.parent.attrs.id).toBe("z2");
      expect($afterZeroMove.parentOffset).toBe(0);
      zeroEditor.destroy();
      zeroDoc.destroy();

      // 4. Undo after a large deletion where beforeTransactionSelection.absAnchor exceeds the
      // shortened pre-undo oldDoc.content.size must not throw RangeError.
      const undoDoc = new Y.Doc();
      const seed4 = new Editor({ element: null, extensions: noteExtensions() });
      prosemirrorToYXmlFragment(
        seed4.schema.nodeFromJSON({
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { id: "u1" },
              content: [{ type: "text", text: "A long sentence that will be shortened." }],
            },
          ],
        }),
        undoDoc.getXmlFragment(MIND_CONTENT_FIELD),
      );
      seed4.destroy();
      const undoManager = new Y.UndoManager(undoDoc.getXmlFragment(MIND_CONTENT_FIELD), {
        trackedOrigins: new Set([ySyncPluginKey]),
      });
      const undoEditor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({
            document: undoDoc,
            field: MIND_CONTENT_FIELD,
            yUndoOptions: { undoManager },
          }),
        ],
      });
      // Place caret near the end (absAnchor > shortened doc size), delete most of the text, then undo.
      const endPos = undoEditor.state.doc.content.size - 1;
      undoEditor.commands.setTextSelection(endPos);
      undoEditor.commands.deleteRange({ from: 3, to: endPos });
      expect(undoEditor.state.doc.content.size).toBeLessThan(endPos);
      expect(() => undoManager.undo()).not.toThrow();
      expect(undoEditor.getText()).toBe("A long sentence that will be shortened.");
      undoEditor.destroy();
      undoManager.destroy();
      undoDoc.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
