import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import {
  NOTE_BLOCK_TYPES,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
} from "../../../core/api";
import type { MessageKey } from "../../../shared/i18n";
import { readProposalAttribute } from "../../../shared/proposals";
import { touchesPendingDeletion } from "./findInMindReplace";
import { focusNow } from "./footnoteSchema";
import { turnBlocks } from "./turnBlocks";

/** What the selection menu's "Text ›" turns the selected Blocks into. */
export interface TurnInto {
  id: string;
  label: MessageKey;
  /** Whether the selection already is this. */
  active(editor: Editor): boolean;
  /** Whether this target is unavailable for the current selection. */
  disabled?(editor: Editor): boolean;
  run(editor: Editor): boolean;
}

const BLOCK_KINDS: readonly TurnInto[] = [
  ...([1, 2, 3] as const).map(
    (level): TurnInto => ({
      id: `heading-${level}`,
      label: `editor.slash.heading${level}`,
      active: (editor) => editor.isActive("heading", { level }),
      run: (editor) => turnBlocks(editor, (chain) => chain.setHeading({ level })),
    }),
  ),
  {
    id: "bullet-list",
    label: "editor.turnInto.bulletList",
    active: (editor) => editor.isActive("bulletList"),
    run: (editor) =>
      turnBlocks(editor, (chain) => chain.wrapInList("bulletList"), { keepOuterLists: true }),
  },
  {
    id: "ordered-list",
    label: "editor.turnInto.orderedList",
    active: (editor) => editor.isActive("orderedList"),
    run: (editor) =>
      turnBlocks(editor, (chain) => chain.wrapInList("orderedList"), { keepOuterLists: true }),
  },
  {
    id: "quote",
    label: "editor.turnInto.quote",
    active: (editor) => editor.isActive("blockquote"),
    run: (editor) => turnBlocks(editor, (chain) => chain.setBlockquote()),
  },
  {
    id: "table",
    label: "editor.slash.table",
    active: (editor) => editor.isActive("table"),
    disabled: (editor) => !canTurnIntoTable(editor),
    run: (editor) => turnIntoTable(editor),
  },
];

function rangeHasProposal(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])) {
      found = true;
      return false;
    }
    if (
      node.isText &&
      node.marks.some(
        (mark) =>
          mark.type.name === PROPOSAL_DELETE_MARK || mark.type.name === PROPOSAL_INSERT_MARK,
      )
    ) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function canTurnIntoTable(editor: Editor): boolean {
  const { doc, selection } = editor.state;
  const { $from, $to } = selection;
  if ($from.depth === 0 || $to.depth === 0) return false;
  return !rangeHasProposal(doc, $from.before(1), $to.after(1));
}

/** A line's inline content split into cells at its tabs, its marks and Citations kept. */
function cellsOf(line: Fragment): Fragment[] {
  const cells: ProseMirrorNode[][] = [[]];
  line.forEach((node) => {
    const parts = node.isText ? (node.text ?? "").split("\t") : [null];
    parts.forEach((part, index) => {
      if (index > 0) cells.push([]);
      const cell = cells[cells.length - 1] as ProseMirrorNode[];
      if (part === null) cell.push(node);
      else if (part) cell.push(node.type.schema.text(part, node.marks));
    });
  });
  return cells.map((nodes) => Fragment.fromArray(nodes));
}

/**
 * Each line of the Blocks the selection touches becomes a row, cut into cells
 * at tabs, as text copied from a sheet has them. No heading row: whether the
 * first line is one is the User's call, as in Word's Convert Text to Table.
 */
function turnIntoTable(editor: Editor): boolean {
  if (!canTurnIntoTable(editor)) return false;
  const { doc, schema, selection } = editor.state;
  const { $from, $to } = selection;
  if ($from.depth === 0 || $to.depth === 0) return false;
  const from = $from.before(1);
  const to = $to.after(1);
  const lines: Fragment[][] = [];
  doc.nodesBetween(from, to, (node) => {
    if (!node.isTextblock) return true;
    const texts = node.type.spec.code
      ? node.textContent.split("\n").map((line) => Fragment.from(line ? schema.text(line) : null))
      : [node.content];
    for (const text of texts) lines.push(cellsOf(text));
    return false;
  });
  const { table, tableRow, tableCell, paragraph } = schema.nodes;
  if (lines.length === 0 || !table || !tableRow || !tableCell || !paragraph) return false;
  const columns = Math.max(...lines.map((cells) => cells.length));
  const rows = lines.map((cells) =>
    tableRow.create(
      null,
      Array.from({ length: columns }, (_, column) =>
        tableCell.create(null, paragraph.create(null, cells[column] ?? Fragment.empty)),
      ),
    ),
  );
  const done = editor.commands.command(({ tr }) => {
    tr.replaceWith(from, to, table.create(null, rows));
    tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1)));
    return true;
  });
  if (done) focusNow(editor);
  return done;
}

const TEXT: TurnInto = {
  id: "text",
  label: "editor.slash.text",
  active: (editor) => !BLOCK_KINDS.some((kind) => kind.active(editor)),
  run: (editor) => turnBlocks(editor),
};

export const TURN_INTO: readonly TurnInto[] = [TEXT, ...BLOCK_KINDS];

/** What the selection is now. */
export const currentTurnInto = (editor: Editor): TurnInto =>
  BLOCK_KINDS.find((kind) => kind.active(editor)) ?? TEXT;

const NOT_TURNED: readonly string[] = ["codeBlock", "blockMath", "table", "chart", "wordBlock"];

/**
 * Whether the selection lies in Notes of text: Questions and Answers are not
 * turned into anything else, and neither are code blocks, formulas, tables,
 * charts and what a Word import kept as it is.
 */
export function canTurnInto(editor: Editor): boolean {
  const { doc, selection } = editor.state;
  let ok = true;
  doc.nodesBetween(selection.from, selection.to, (node, _pos, parent) => {
    if (parent === doc) {
      const name = node.type.name;
      ok =
        ok && (NOTE_BLOCK_TYPES as readonly string[]).includes(name) && !NOT_TURNED.includes(name);
    }
    return ok;
  });
  return ok;
}

/** Whether the selection sits inside one line of text, which a formula can replace. */
export function inOneTextblock(editor: Editor): boolean {
  const { $from, $to } = editor.state.selection;
  return $from.sameParent($to) && $from.parent.isTextblock;
}

/** Whether the selection can become an inline formula: one line, touching no pending deletions. */
export function canSelectionToMath(editor: Editor): boolean {
  if (!inOneTextblock(editor)) return false;
  const { doc, selection } = editor.state;
  return !touchesPendingDeletion(doc, selection.from, selection.to);
}

/** The selected text replaced by an inline formula written in it; where the formula is, for its LaTeX field to open at, or null. */
export function selectionToMath(editor: Editor): number | null {
  if (!canSelectionToMath(editor)) return null;
  const { from, to } = editor.state.selection;
  const latex = editor.state.doc.textBetween(from, to);
  const inserted = editor.commands.insertContentAt(
    { from, to },
    { type: "inlineMath", attrs: { latex } },
  );
  return inserted && editor.state.doc.nodeAt(from)?.type.name === "inlineMath" ? from : null;
}

/** Marks that only style text appearance; every semantic mark (checks, comments, proposals, Word runs) stays intact. */
const FORMATTING_MARKS: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "strike",
  "underline",
  "code",
  "link",
  "highlight",
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  SUPERSCRIPT_MARK,
  SUBSCRIPT_MARK,
]);

/** Clear formatting: removes only the marks in `FORMATTING_MARKS`. */
export function clearFormatting(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .command(({ tr }) => {
      const formats = Object.values(tr.doc.type.schema.marks).filter((type) =>
        FORMATTING_MARKS.has(type.name),
      );
      for (const { $from, $to } of tr.selection.ranges) {
        for (const type of formats) tr.removeMark($from.pos, $to.pos, type);
      }
      return true;
    })
    .run();
}

/** A typed address as a link target: "example.com" is taken as https. */
export function linkTarget(typed: string): string {
  const value = typed.trim();
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
}

/** Runs a change as an Undo step of its own, rather than merged with the typing just before or after it. */
export function asOwnUndoStep<T>(editor: Editor, run: () => T): T {
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  undo?.stopCapturing();
  const result = run();
  undo?.stopCapturing();
  return result;
}

/**
 * Sets the link of the selected text, or of the whole link the cursor is in, to
 * the address typed; an empty address takes the link off. One Undo step.
 */
export function applyLink(editor: Editor, typed: string): void {
  focusNow(editor);
  asOwnUndoStep(editor, () => {
    const chain = editor.chain();
    if (typed.trim() === "") return chain.extendMarkRange("link").unsetLink().run();
    // Editing a link changes all of it, not just the part selected.
    if (editor.isActive("link")) chain.extendMarkRange("link");
    return chain.setLink({ href: linkTarget(typed) }).run();
  });
}

/** What the editor's element is told when ⌘K asks to edit the link at the selection. */
export const LINK_EDIT = "link-edit";

export const requestLinkEdit = (editor: Editor): boolean =>
  editor.view.dom.dispatchEvent(new CustomEvent(LINK_EDIT));
