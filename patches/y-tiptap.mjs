// Run as postinstall, with Node's built-ins only: sets our functions in place of @tiptap/y-tiptap's
// in both builds the package ships (dist/y-tiptap.js and dist/y-tiptap.cjs):
// - updateYText, with the format step in y-tiptap/formatChanges.mjs, so an edit sets only the
//   marks that changed (#2988);
// - attributesToMarks and marksToAttributes, from y-tiptap/marks.mjs, so each check, comment and
//   assistant's change is kept under a key of its own (#2996);
// - the undo plugin's view, so an Undo history a tab keeps outlives each editor it shows the Note
//   in (#3115): the view takes off only its own listeners, ends only a history it made, and keeps a
//   step's selection under the Note's type rather than under that one editor's binding;
// - recoverSelectionEndpoint, isMisresolvedAfterStructuralChange and isMisresolvedTextPosition,
//   from y-tiptap/selectionRecovery.mjs, so in-place remote edits keep Yjs's CRDT-mapped caret
//   instead of overwriting it with the stale pre-edit offset (#3839);
// - the two rebuilds from Yjs, after a change and when a view of the Note starts (as it does each
//   time a plugin is added to the editor), so a block built the same as before keeps its node: every
//   block made new had the editor and all that reads the Note draw and read it all again, a whole
//   Note's work for each Citation check's results arriving and each plugin added as it opens (#3943).
// A function already ours is left as it is. One that isn't the library's own, found once, stops the
// install: an upgrade of the library waits until someone has looked.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "3.0.9";
const BUILDS = ["dist/y-tiptap.js", "dist/y-tiptap.cjs"];
// The ES build calls the diff, lib0's map and Yjs by their names, the CommonJS build through modules.
const DIFFS = ["simpleDiff", "diff.simpleDiff"];
const MAPS = ["map", "map__namespace"];
const YJS = ["Y", "Y__namespace"];
const YJS_AND_SELECTION = [
  ["Y", "Selection"],
  ["Y__namespace", "prosemirrorState.Selection"],
];
const NODE_AND_TEXT_SELECTION = [
  ["NodeSelection", "TextSelection"],
  ["prosemirrorState.NodeSelection", "prosemirrorState.TextSelection"],
];

const updateYText = (diff, format) => `const updateYText = (ytext, ptexts, meta) => {
  meta.mapping.set(ytext, ptexts);
  const { nAttrs, str } = ytextTrans(ytext);
  const content = ptexts.map((p) => ({
    insert: /** @type {any} */ (p).text,
    attributes: Object.assign({}, nAttrs, marksToAttributes(p.marks, meta))
  }));
  const { insert, remove, index } = ${diff}(
    str,
    content.map((c) => c.insert).join('')
  );
  ytext.delete(index, remove);
  ytext.insert(index, insert);
${format}
};
`;

/** The library's own updateYText, as 3.0.9 ships it in the build that calls the diff as `diff`. */
export const libraryUpdateYText = (diff) =>
  updateYText(
    diff,
    `  ytext.applyDelta(
    content.map((c) => ({ retain: c.insert.length, attributes: c.attributes }))
  );`,
  );

/** updateYText with the format step, followed by the step's own functions (`helpers`). */
export const patchedUpdateYText = (diff, helpers) =>
  `${updateYText(diff, "  ytext.applyDelta(formatChanges(ytext, content));")}\n${helpers}`;

/** The library's own attributesToMarks, the same in both builds. */
export const LIBRARY_ATTRIBUTES_TO_MARKS = `const attributesToMarks = (attrs, schema) => {
  /**
   * @type {Array<import('prosemirror-model').Mark>}
   */
  const marks = [];
  for (const markName in attrs) {
    // remove hashes if necessary
    marks.push(schema.mark(yattr2markname(markName), attrs[markName]));
  }
  return marks
};
`;

/** The library's own marksToAttributes, in the build that calls lib0's map as `map`. */
export const libraryMarksToAttributes = (map) => `const marksToAttributes = (marks, meta) => {
  const pattrs = {};
  marks.forEach((mark) => {
    if (mark.type.name !== 'ychange') {
      const isOverlapping = ${map}.setIfUndefined(meta.isOMark, mark.type, () => !mark.type.excludes(mark.type));
      pattrs[isOverlapping ? \`\${mark.type.name}--\${hashOfJSON(mark.toJSON())}\` : mark.type.name] = mark.attrs;
    }
  });
  return pattrs
};
`;

/** The undo plugin's apply, the same in both builds. */
export const LIBRARY_UNDO_APPLY = `      if (binding) {
        return {
          undoManager,
          prevSel: getRelativeSelection(binding, oldState),
          hasUndoOps,
          hasRedoOps
        }
      } else {
`;

/** Keep prevSel across appended and Yjs-origin transactions, where binding does not match oldState. */
export const PATCHED_UNDO_APPLY = `      if (binding) {
        const keepPrevSel = tr.getMeta('appendedTransaction') !== undefined || Boolean(tr.getMeta(ySyncPluginKey)?.isChangeOrigin);
        return {
          undoManager,
          prevSel: keepPrevSel ? val.prevSel : getRelativeSelection(binding, oldState),
          hasUndoOps,
          hasRedoOps
        }
      } else {
`;

/** The undo plugin view's listeners and the start of its end, the same in both builds. */
export const LIBRARY_UNDO_VIEW = `    undoManager.on('stack-item-added', ({ stackItem }) => {
      const binding = ystate.binding;
      if (binding) {
        stackItem.meta.set(binding, yUndoPluginKey.getState(view.state).prevSel);
      }
    });
    undoManager.on('stack-item-popped', ({ stackItem }) => {
      const binding = ystate.binding;
      if (binding) {
        binding.beforeTransactionSelection = stackItem.meta.get(binding) || binding.beforeTransactionSelection;
      }
    });
    return {
      destroy: () => {
        undoManager.destroy();
`;

/** Our earlier #3115 undo view, which an install that kept node_modules still has. */
const EARLIER_UNDO_VIEW = `    const added = ({ stackItem }) => {
      const binding = ystate.binding;
      if (binding) {
        stackItem.meta.set(binding.type, yUndoPluginKey.getState(view.state).prevSel);
      }
    };
    const popped = ({ stackItem }) => {
      const binding = ystate.binding;
      if (binding) {
        binding.beforeTransactionSelection = stackItem.meta.get(binding.type) || binding.beforeTransactionSelection;
      }
    };
    undoManager.on('stack-item-added', added);
    undoManager.on('stack-item-popped', popped);
    return {
      destroy: () => {
        undoManager.off('stack-item-added', added);
        undoManager.off('stack-item-popped', popped);
        // A history given to the plugin is its giver's to end (#3115).
        if (undoManager._yTiptapDocDestroyListeners === undefined) return;
        undoManager.destroy();
`;

export const PATCHED_UNDO_VIEW = `    let poppedMeta = null;
    const beforeObserver = (transaction) => {
      const binding = ystate.binding;
      if (!binding || transaction.origin !== undoManager || undoManager.currStackItem == null) return;
      const current = undoManager.currStackItem;
      const saved = current.meta.get(binding.type);
      const savedAfter = current.meta.get('afterSelection') || null;
      poppedMeta = {
        before: savedAfter || binding.beforeTransactionSelection,
        after: saved || binding.beforeTransactionSelection,
      };
      if (saved) {
        binding.beforeTransactionSelection = saved;
        binding._undoRedoSelection = true;
      }
    };
    const afterAll = () => {
      poppedMeta = null;
      if (ystate.binding) ystate.binding._undoRedoSelection = false;
    };
    const added = ({ stackItem, origin }) => {
      const binding = ystate.binding;
      if (!binding) return;
      if ((undoManager.undoing || undoManager.redoing) && poppedMeta) {
        stackItem.meta.set(binding.type, poppedMeta.before);
        stackItem.meta.set('afterSelection', poppedMeta.after);
        return;
      }
      const before = origin === ySyncPluginKey
        ? yUndoPluginKey.getState(view.state).prevSel
        : (binding.beforeTransactionSelection || yUndoPluginKey.getState(view.state).prevSel);
      stackItem.meta.set(binding.type, before);
      stackItem.meta.set('afterSelection', getRelativeSelection(binding, view.state));
    };
    const updated = ({ stackItem }) => {
      const binding = ystate.binding;
      if (!binding || undoManager.undoing || undoManager.redoing) return;
      stackItem.meta.set('afterSelection', getRelativeSelection(binding, view.state));
    };
    const doc = ystate.doc;
    doc.on('beforeObserverCalls', beforeObserver);
    doc.on('afterAllTransactions', afterAll);
    undoManager.on('stack-item-added', added);
    undoManager.on('stack-item-updated', updated);
    return {
      destroy: () => {
        doc.off('beforeObserverCalls', beforeObserver);
        doc.off('afterAllTransactions', afterAll);
        undoManager.off('stack-item-added', added);
        undoManager.off('stack-item-updated', updated);
        // A history given to the plugin is its giver's to end (#3115).
        if (undoManager._yTiptapDocDestroyListeners === undefined) return;
        undoManager.destroy();
`;

/** The library's selection restore in _typeChanged, in the build calling Yjs `y`. */
export const libraryRestoreSelection = (y) => `      restoreRelativeSelection(tr, this.beforeTransactionSelection, this, oldDoc);
      tr = tr.setMeta(ySyncPluginKey, { isChangeOrigin: true, isUndoRedoOperation: transaction.origin instanceof ${y}.UndoManager });
`;

/** Skip oldDoc structural recovery for Undo/Redo selections whose absAnchor came from an earlier doc. */
export const patchedRestoreSelection = (y, sel) => `      const isUndoRedo = Boolean(this._undoRedoSelection);
      restoreRelativeSelection(tr, this.beforeTransactionSelection, this, isUndoRedo ? null : oldDoc);
      if (isUndoRedo && !tr.selectionSet && this.beforeTransactionSelection?.absHead != null) {
        const at = Math.max(0, Math.min(this.beforeTransactionSelection.absHead, tr.doc.content.size));
        tr.setSelection(${sel}.near(tr.doc.resolve(at)));
      }
      tr = tr.setMeta(ySyncPluginKey, { isChangeOrigin: true, isUndoRedoOperation: transaction.origin instanceof ${y}.UndoManager });
`;

/** The library's createSafeNodeSelection, in the build calling NodeSelection/TextSelection as `ns`/`ts`. */
export const libraryCreateSafeNodeSelection = (ns, ts) => `const createSafeNodeSelection = (tr, pos) => {
  const $pos = tr.doc.resolve(pos);
  if ($pos.nodeAfter) {
    return ${ns}.create(tr.doc, pos)
  } else {
    return ${ts}.near($pos)
  }
};
`;

/** Avoid creating a NodeSelection on a non-selectable node (such as text) when a selected atom is replaced. */
export const patchedCreateSafeNodeSelection = (ns, ts) => `const createSafeNodeSelection = (tr, pos) => {
  const $pos = tr.doc.resolve(pos);
  if ($pos.nodeAfter && ${ns}.isSelectable($pos.nodeAfter)) {
    return ${ns}.create(tr.doc, pos)
  } else {
    return ${ts}.near($pos)
  }
};
`;

/** The library's own recoverSelectionEndpoint, the same in both builds. */
export const LIBRARY_RECOVER_SELECTION_ENDPOINT = `const recoverSelectionEndpoint = (newDoc, oldDoc, oldAbs, resolved) => {
  if (oldAbs == null) {
    return resolved
  }
  const misresolved = resolved === null ||
    (oldAbs > 1 && resolved <= 1) ||
    isMisresolvedAfterStructuralChange(oldDoc, newDoc, oldAbs, resolved);
  if (!misresolved) {
    return resolved
  }
  const recovered = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs);
  return recovered !== null ? recovered : resolved
};
`;

/** The library's own isMisresolvedAfterStructuralChange, the same in both builds. */
export const LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE = `const isMisresolvedAfterStructuralChange = (oldDoc, newDoc, oldAbs, resolvedAbs) => {
  if (resolvedAbs === null) {
    return false
  }
  const $old = oldDoc.resolve(oldAbs);
  const $new = newDoc.resolve(resolvedAbs);
  if (!$old.parent.isTextblock) {
    return false
  }
  // A textblock cursor cannot legitimately resolve into a non-textblock;
  // a structural reorder replaced the block via delete + insert.
  if (!$new.parent.isTextblock) {
    return true
  }
  if ($old.parent.textContent !== $new.parent.textContent) {
    return true
  }
  if ($old.parentOffset !== 0 && $new.parentOffset === 0) {
    return true
  }
  const bothAtStart = $old.parentOffset === 0 && $new.parentOffset === 0;
  // A changed offset, type or attrs hints at a same-text sibling. When all
  // of them agree there is no signal left and the Yjs resolution must win.
  const suspicious = $old.parentOffset !== $new.parentOffset ||
    $old.parent.type !== $new.parent.type ||
    !attrsEqual($old.parent.attrs, $new.parent.attrs);
  if (bothAtStart || suspicious) {
    const expected = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs);
    return expected !== null && expected !== resolvedAbs
  }
  return false
};
`;

/** The library's own isMisresolvedTextPosition, in the build that calls Yjs as \`y\`. */
export const libraryIsMisresolvedTextPosition = (y) => `const isMisresolvedTextPosition = (y, relPos, absPos) => {
  if (absPos === null) {
    return false
  }
  const decoded = ${y}.createAbsolutePositionFromRelativePosition(relPos, y);
  return decoded !== null &&
    decoded.type instanceof ${y}.XmlText &&
    relPos.item !== null &&
    absPos <= 1
};
`;

/** isMisresolvedTextPosition checking live Yjs ancestry instead of blindly dropping absPos <= 1. */
export const patchedIsMisresolvedTextPosition = (y, helper) => `${helper}\nconst isMisresolvedTextPosition = (y, relPos, absPos) => {
  if (absPos === null) {
    return false
  }
  const decoded = ${y}.createAbsolutePositionFromRelativePosition(relPos, y);
  return decoded !== null &&
    decoded.type instanceof ${y}.XmlText &&
    hasDeletedYjsAncestor(decoded.type)
};
`;

/** The library's rebuild of the Note after a change from Yjs, the same in both builds. */
export const LIBRARY_REBUILD = `      // Rebuild the full Y↔PM mapping so relative cursor positions resolve against
      // current node sizes after structural changes (e.g. drag-and-drop block moves).
      this.mapping.clear();
      const fragmentContent = this.type.toArray().map((t) =>
        createNodeIfNotExists(
          /** @type {Y.XmlElement | Y.XmlHook} */ (t),
          this.prosemirrorView.state.schema,
          this
        )
      ).filter((n) => n !== null);
`;

/** The rebuild, keeping the node of each block a change left as it was (`KEEPING_BLOCKS`). */
export const PATCHED_REBUILD = `      // Rebuild the full Y↔PM mapping so relative cursor positions resolve against
      // current node sizes after structural changes (e.g. drag-and-drop block moves).
      // An in-place change inside blocks already cleared every touched type and its ancestors from
      // this.mapping above: untouched blocks keep their nodes without rebuilding the whole Note (#3943).
      let fragmentContent;
      if (events.some((e) => e.target === this.type)) {
        const held = new Map(this.type.toArray().map((t) => [t, this.mapping.get(t)]));
        this.mapping.clear();
        fragmentContent = this._keepingBlocks(held, (t) =>
          createNodeIfNotExists(
            /** @type {Y.XmlElement | Y.XmlHook} */ (t),
            this.prosemirrorView.state.schema,
            this
          )
        );
      } else {
        fragmentContent = this.type.toArray().map((t) =>
          createNodeIfNotExists(
            /** @type {Y.XmlElement | Y.XmlHook} */ (t),
            this.prosemirrorView.state.schema,
            this
          )
        ).filter((n) => n !== null);
      }
`;

/** The library's whole rebuild when a view of the Note starts, the same in both builds. */
export const LIBRARY_FORCE_RERENDER = `  _forceRerender () {
    this.mapping.clear();
    this.mux(() => {
      // If this is a forced rerender, this might neither happen as a pm change nor within a Yjs
      // transaction. Then the "before selection" doesn't exist. In this case, we need to create a
      // relative position before replacing content. Fixes #126
      const sel = this.beforeTransactionSelection !== null ? null : this.prosemirrorView.state.selection;
      const fragmentContent = this.type.toArray().map((t) =>
        createNodeFromYElement(
          /** @type {Y.XmlElement} */ (t),
          this.prosemirrorView.state.schema,
          this
        )
      ).filter((n) => n !== null);
`;

/**
 * The blocks built again from Yjs, each one built the same as the node it had (`held`) kept as
 * that node, with the mapping pointed back at it and its parts: the same in every way, so its size
 * and each cursor in it are too. A new node for every block, at each change from Yjs and each time
 * a plugin is added to the editor, had everything that reads the Note read and draw it all again.
 */
const KEEPING_BLOCKS = `  _keepingBlocks (held, build) {
    const kept = new Map();
    const keep = (built, node) => {
      kept.set(built, node);
      built.forEach((child, _, at) => {
        if (!child.isText) keep(child, node.child(at));
      });
    };
    const blocks = this.type.toArray().map((t) => {
      const built = build(t);
      const node = held.get(t);
      if (built === null || node === undefined || !built.eq(node)) return built;
      keep(built, node);
      return node;
    }).filter((n) => n !== null);
    for (const [type, built] of this.mapping) {
      const node = kept.get(built);
      if (node !== undefined) this.mapping.set(type, node);
    }
    return blocks;
  }

`;

/** The rebuild when a view starts, keeping each block's node as the rebuild after a change does. */
export const PATCHED_FORCE_RERENDER = `${KEEPING_BLOCKS}  _forceRerender () {
    const held = new Map(this.type.toArray().map((t) => [t, this.mapping.get(t)]));
    this.mapping.clear();
    this.mux(() => {
      // If this is a forced rerender, this might neither happen as a pm change nor within a Yjs
      // transaction. Then the "before selection" doesn't exist. In this case, we need to create a
      // relative position before replacing content. Fixes #126
      const sel = this.beforeTransactionSelection !== null ? null : this.prosemirrorView.state.selection;
      const fragmentContent = this._keepingBlocks(held, (t) =>
        createNodeFromYElement(
          /** @type {Y.XmlElement} */ (t),
          this.prosemirrorView.state.schema,
          this
        )
      );
`;

/** The functions the package gets from formatChanges.mjs: from its first export on, not exported. */
export function helpersOf(source) {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.indexOf("\nexport ");
  if (start < 0) throw new Error("patches/y-tiptap/formatChanges.mjs exports nothing.");
  return text.slice(start + 1).replace(/^export /gm, "");
}

/** One function of a patch module as the package gets it: its own text, not exported. */
function functionOf(source, name) {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.indexOf(`\nexport const ${name} = `);
  const end = text.indexOf("\n};\n", start);
  if (start < 0 || end < 0) throw new Error(`patches/y-tiptap module has no ${name}.`);
  return text.slice(start + 1, end + 4).replace(/^export /, "");
}

/** A function and the non-exported helpers immediately following it up to the next export. */
function sectionOf(source, name) {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.indexOf(`\nexport const ${name} = `);
  if (start < 0) throw new Error(`patches/y-tiptap module has no ${name}.`);
  const next = text.indexOf("\nexport ", start + 1);
  const body = next < 0 ? text.slice(start + 1) : text.slice(start + 1, next);
  return `${body.trimEnd().replace(/^export /gm, "")}\n`;
}

/** What the package gets from our files: format step, mark functions, and selection recovery. */
export function partsOf(formatSource, marksSource, selectionSource) {
  return {
    format: helpersOf(formatSource),
    attributesToMarks: functionOf(marksSource, "attributesToMarks"),
    marksToAttributes: functionOf(marksSource, "marksToAttributes"),
    recoverSelectionEndpoint: functionOf(selectionSource, "recoverSelectionEndpoint"),
    isMisresolvedAfterStructuralChange: sectionOf(
      selectionSource,
      "isMisresolvedAfterStructuralChange",
    ),
    hasDeletedYjsAncestor: functionOf(selectionSource, "hasDeletedYjsAncestor"),
  };
}

/** Each function set at install: the issue it is for, and the library's text with ours for it. */
export const replacementsOf = (parts) => [
  {
    name: "updateYText",
    issue: "#2988",
    variants: DIFFS.map((diff) => ({
      library: libraryUpdateYText(diff),
      ours: patchedUpdateYText(diff, parts.format),
    })),
  },
  {
    name: "attributesToMarks",
    issue: "#2996",
    variants: [{ library: LIBRARY_ATTRIBUTES_TO_MARKS, ours: parts.attributesToMarks }],
  },
  {
    name: "marksToAttributes",
    issue: "#2996",
    variants: MAPS.map((map) => ({
      library: libraryMarksToAttributes(map),
      ours: parts.marksToAttributes,
    })),
  },
  {
    name: "the undo plugin's apply",
    issue: "#3115",
    variants: [{ library: LIBRARY_UNDO_APPLY, ours: PATCHED_UNDO_APPLY }],
  },
  {
    name: "the undo plugin's view",
    issue: "#3115",
    variants: [
      { library: LIBRARY_UNDO_VIEW, ours: PATCHED_UNDO_VIEW },
      { library: EARLIER_UNDO_VIEW, ours: PATCHED_UNDO_VIEW },
    ],
  },
  {
    name: "the selection restore in _typeChanged",
    issue: "#3115",
    variants: YJS_AND_SELECTION.map(([y, sel]) => ({
      library: libraryRestoreSelection(y),
      ours: patchedRestoreSelection(y, sel),
    })),
  },
  {
    name: "createSafeNodeSelection",
    issue: "#3115",
    variants: NODE_AND_TEXT_SELECTION.map(([ns, ts]) => ({
      library: libraryCreateSafeNodeSelection(ns, ts),
      ours: patchedCreateSafeNodeSelection(ns, ts),
    })),
  },
  {
    name: "recoverSelectionEndpoint",
    issue: "#3839",
    variants: [
      { library: LIBRARY_RECOVER_SELECTION_ENDPOINT, ours: parts.recoverSelectionEndpoint },
    ],
  },
  {
    name: "isMisresolvedAfterStructuralChange",
    issue: "#3839",
    variants: [
      {
        library: LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE,
        ours: parts.isMisresolvedAfterStructuralChange,
      },
    ],
  },
  {
    name: "isMisresolvedTextPosition",
    issue: "#3839",
    variants: YJS.map((y) => ({
      library: libraryIsMisresolvedTextPosition(y),
      ours: patchedIsMisresolvedTextPosition(y, parts.hasDeletedYjsAncestor),
    })),
  },
  {
    name: "the rebuild after a change from Yjs",
    issue: "#3943",
    variants: [{ library: LIBRARY_REBUILD, ours: PATCHED_REBUILD }],
  },
  {
    name: "the rebuild when a view of the Note starts",
    issue: "#3943",
    variants: [{ library: LIBRARY_FORCE_RERENDER, ours: PATCHED_FORCE_RERENDER }],
  },
];

const occurrences = (text, part) => {
  const found = [];
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) found.push(at);
  return found;
};

/**
 * A build's text with our functions: "already" when it has every one, "patched" with the new text
 * when it held the library's own of each that was missing, once. Line endings are kept as the build
 * had them. Throws, naming the function's issue, for any other build.
 */
export function patchBuild(text, parts) {
  let lf = text.replace(/\r\n/g, "\n");
  let replaced = false;
  for (const { name, issue, variants } of replacementsOf(parts)) {
    if (variants.some(({ ours }) => lf.includes(ours))) continue;
    const found = variants.flatMap((variant) =>
      occurrences(lf, variant.library).map((at) => ({ variant, at })),
    );
    const [only] = found;
    if (found.length !== 1 || !only) {
      throw new Error(
        `y-tiptap's ${name} was found ${found.length} times where ${issue} replaces it once. ` +
          `If node_modules holds an older form of this patch, run npm ci; if @tiptap/y-tiptap ` +
          `changed, check that ${issue}'s fix still belongs there and update patches/y-tiptap.mjs.`,
      );
    }
    lf =
      lf.slice(0, only.at) + only.variant.ours + lf.slice(only.at + only.variant.library.length);
    replaced = true;
  }
  if (!replaced) return { status: "already", text };
  return { status: "patched", text: text.includes("\r\n") ? lf.replace(/\n/g, "\r\n") : lf };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const library = join(here, "..", "node_modules", "@tiptap", "y-tiptap");
  const { version } = JSON.parse(readFileSync(join(library, "package.json"), "utf8"));
  if (version !== VERSION) {
    throw new Error(
      `@tiptap/y-tiptap is ${version}, and #2988's, #2996's, #3115's, #3839's and #3943's fixes are for ${VERSION}: ` +
        `check that they still belong there, then update patches/y-tiptap.mjs.`,
    );
  }
  const parts = partsOf(
    readFileSync(join(here, "y-tiptap", "formatChanges.mjs"), "utf8"),
    readFileSync(join(here, "y-tiptap", "marks.mjs"), "utf8"),
    readFileSync(join(here, "y-tiptap", "selectionRecovery.mjs"), "utf8"),
  );
  for (const build of BUILDS) {
    const file = join(library, build);
    const { status, text } = patchBuild(readFileSync(file, "utf8"), parts);
    if (status === "patched") writeFileSync(file, text);
    console.log(
      `@tiptap/y-tiptap ${build}: ${status === "patched" ? "patched" : "already patched"} (#2988, #2996, #3115, #3839, #3943)`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`patches/y-tiptap.mjs: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
