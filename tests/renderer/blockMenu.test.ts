/**
 * A Block's one menu (#608): the handle's ⋯, a right-click and the context-menu key open the
 * menu registered for the `block` kind, whose items are commands with their own keys and ⌘K
 * entries. Each command here does what the handle's own items did: Include in context turns a
 * Block of the User's text out of the Question context and back, and Delete takes a Block away,
 * one step of the Note's Undo each.
 */
import { Editor, type Extension, type JSONContent } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions";
import { DOMParser } from "linkedom";
import { afterEach, beforeAll, expect, test } from "vitest";
import { INCLUDE_IN_CONTEXT_ATTRIBUTE, QUESTION_BLOCK } from "../../src/core/api";
import { readMindHandle } from "../../src/renderer/src/commands/handles";
import { buildMenu, isMenuItem, menuLeavesOut } from "../../src/renderer/src/commands/menus";
import "../../src/renderer/src/commands/objectMenus";
import { isInTable } from "@tiptap/pm/tables";
import {
  type Command,
  type CommandContext,
  commands,
  offered,
} from "../../src/renderer/src/commands/registry";
import { BlockCommands } from "../../src/renderer/src/editor/blockCommands";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { emptyTable } from "../../src/renderer/src/editor/tableCommands";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
// The note's commands reach the store, which reads the bridge the preload exposes.
const bridge = new Proxy({}, { get: () => () => () => undefined });
Object.assign(page.defaultView, { [BRIDGE_KEY]: bridge, [FILES_BRIDGE_KEY]: bridge });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const paragraph = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});
const question = (id: string, text: string): JSONContent => ({
  type: QUESTION_BLOCK,
  attrs: { id },
  content: [{ type: "text", text }],
});

const editors: Editor[] = [];
let NoteKeymap: Extension;
let blockCommands: readonly Command[];
let blockIn: typeof import("../../src/renderer/src/commands/blocks").blockIn;
let notInBlockMenu: typeof import("../../src/renderer/src/commands/blocks").notInBlockMenu;
// The commands and the note's keys reach the bridge as they load, so they load once it is set.
beforeAll(async () => {
  const [keymap, blocks, footnotes, tables] = await Promise.all([
    import("../../src/renderer/src/editor/noteKeymap"),
    import("../../src/renderer/src/commands/blocks"),
    import("../../src/renderer/src/commands/footnotes"),
    import("../../src/renderer/src/commands/tables"),
  ]);
  NoteKeymap = keymap.NoteKeymap;
  blockCommands = blocks.blockCommands;
  blockIn = blocks.blockIn;
  notInBlockMenu = blocks.notInBlockMenu;
  for (const command of [
    ...blocks.blockCommands,
    ...footnotes.footnoteCommands,
    ...tables.tableCommands,
  ]) {
    commands.register(command);
  }
});
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  readMindHandle.current = null;
});

async function editorWith(blocks: JSONContent[]): Promise<Editor> {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...noteExtensions(), BlockCommands, NoteKeymap, UndoRedo],
    content: { type: "doc", content: blocks },
  });
  editors.push(editor);
  // The editor is made at once and tells its extensions so on the next turn.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return editor;
}

/** What the handle's menu is given: the Block it stands by as the focus. */
const menuOf = (id: string): CommandContext => ({
  selection: [],
  focus: { kind: "block", id },
  surface: "mind",
});

/** What ⌘K is given with the cursor in the Note in front. */
function paletteIn(editor: Editor): CommandContext {
  readMindHandle.current = { editor, mindId: "mind-1" } as unknown as NonNullable<
    typeof readMindHandle.current
  >;
  return {
    selection: [],
    focus: { kind: "mind", id: "mind-1" },
    surface: "palette",
    place: "note",
  };
}

const idsOf = (ctx: CommandContext) =>
  buildMenu("block", ctx).map((entry) => (isMenuItem(entry) ? entry.command.id : "—"));

const texts = (editor: Editor) => {
  const found: string[] = [];
  editor.state.doc.forEach((node) => {
    found.push(node.textContent);
  });
  return found;
};

test("a Block's menu holds Include in context and Insert footnote, then Delete after a rule", async () => {
  const editor = await editorWith([paragraph("a", "First"), paragraph("b", "Second")]);
  expect(idsOf(menuOf("a"))).toEqual([
    "block.includeInContext",
    "footnote.insert",
    "—",
    "block.delete",
  ]);
  expect(editor.state.doc.childCount).toBe(2);
});

test("a menu lists a table's items for the table it is about, not for one the cursor is in beside it", async () => {
  const table = { ...emptyTable(2, 2), attrs: { id: "t" } };
  const editor = await editorWith([paragraph("a", "First"), table]);
  const inTable = editor.state.doc.child(0).nodeSize + 4;
  editor.commands.setTextSelection(inTable);
  expect(isInTable(editor.state)).toBe(true);
  // A chart or a picture before the table, opened without a pointer, once left the cursor here.
  expect(idsOf(menuOf("a")).filter((id) => id.startsWith("table."))).toEqual([]);
  expect(idsOf(menuOf("t"))).toContain("table.rowAbove");
  expect(idsOf(menuOf("t"))).toContain("table.delete");
  await commands.run("table.delete", menuOf("a"));
  expect(editor.state.doc.childCount).toBe(2);
});

test("a table's ⋯ menu is for editing it: rows and columns, the heading row, then deleting, in three groups", async () => {
  const table = { ...emptyTable(2, 2), attrs: { id: "t" } };
  const editor = await editorWith([paragraph("a", "First"), table]);
  editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 4);
  // As the ⋯ button's menu (TableMenu) offers `only` the table's own, through ObjectMenu's filter.
  const { TABLE_MENU } = await import("../../src/renderer/src/commands/tables");
  const ids = buildMenu("block", menuOf("t"), menuLeavesOut("block", [], TABLE_MENU)).map(
    (entry) => (isMenuItem(entry) ? entry.command.id : "—"),
  );
  expect(ids).toEqual([
    "table.rowAbove",
    "table.rowBelow",
    "table.columnLeft",
    "table.columnRight",
    "—",
    "table.headerRow",
    "table.fitToContent",
    "table.fitToPage",
    "table.equalColumns",
    "table.size",
    "—",
    "table.deleteRow",
    "table.deleteColumn",
    "table.delete",
  ]);
});

test("a table's right-click menu has no Question context switch and no totals, which the Figure schedule has", async () => {
  const table = { ...emptyTable(2, 2), attrs: { id: "t" } };
  const editor = await editorWith([paragraph("a", "First"), table]);
  editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 4);
  const tableNode = editor.state.doc.child(1);
  const ids = buildMenu("block", menuOf("t"), notInBlockMenu(tableNode)).map((entry) =>
    isMenuItem(entry) ? entry.command.id : "—",
  );
  expect(ids).toContain("table.rowBelow");
  expect(ids).toContain("footnote.insert");
  expect(ids).not.toContain("block.includeInContext");
  expect(ids).not.toContain("table.totalRow");
  expect(ids).not.toContain("table.totalColumn");
  expect(ids.at(-1)).toBe("table.delete");
  // ⌘K still offers the totals in the table.
  const listed = commands.list(paletteIn(editor)).map((command) => command.id);
  expect(listed).toContain("table.totalRow");
  expect(listed).toContain("table.totalColumn");
  // Any other Block keeps its Question context switch.
  expect(notInBlockMenu(editor.state.doc.child(0))).toEqual([]);
});

test("a Question has no context flag, so its menu is Delete and Insert footnote", async () => {
  const editor = await editorWith([
    question("q", "When do spring tides happen?"),
    paragraph("a", "Text"),
  ]);
  expect(idsOf(menuOf("q"))).not.toContain("block.includeInContext");
  expect(idsOf(menuOf("q")).at(-1)).toBe("block.delete");
  expect(editor.state.doc.childCount).toBe(2);
});

test("Include in context switches your text out of the Question context and back, one ⌘Z each", async () => {
  const editor = await editorWith([paragraph("a", "First"), paragraph("b", "Second")]);
  const command = blockCommands.find((each) => each.id === "block.includeInContext");
  if (!command) throw new Error("No command.");
  const ctx = menuOf("a");
  const included = () => editor.state.doc.child(0).attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE];
  expect(command.checked?.(ctx)).toBe(true);

  await commands.run("block.includeInContext", ctx);
  expect(included()).toBe(false);
  expect(command.checked?.(ctx)).toBe(false);
  // The other Block is the same as it was.
  expect(editor.state.doc.child(1).attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE]).not.toBe(false);

  editor.commands.undo();
  expect(included()).not.toBe(false);
  expect(command.checked?.(ctx)).toBe(true);
});

test("⌘K offers Include in context and Delete on the Block the cursor is in, only from the Note", async () => {
  const editor = await editorWith([paragraph("a", "First"), paragraph("b", "Second")]);
  editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 2);
  const palette = paletteIn(editor);
  const listed = commands.list(palette).map((command) => command.id);
  expect(listed).toContain("block.includeInContext");
  expect(listed).toContain("block.delete");
  // From a field, or with Documents picked, the cursor's Block isn't what is meant.
  expect(commands.list({ ...palette, place: "field" }).map((each) => each.id)).not.toContain(
    "block.delete",
  );
  expect(commands.list({ ...palette, place: null }).map((each) => each.id)).not.toContain(
    "block.includeInContext",
  );
  expect(
    commands
      .list({ ...palette, selection: [{ kind: "document", id: "d" }] })
      .map((each) => each.id),
  ).not.toContain("block.delete");
});

test("Delete from ⌘K takes away the Block the cursor is in, and one ⌘Z brings it back", async () => {
  const editor = await editorWith([paragraph("a", "First"), paragraph("b", "Second")]);
  editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 2);
  await commands.run("block.delete", paletteIn(editor));
  expect(texts(editor)).toEqual(["First"]);
  editor.commands.undo();
  expect(texts(editor)).toEqual(["First", "Second"]);
});

test("Delete from the keys takes away the Block at the cursor, as the menu names it", async () => {
  const editor = await editorWith([paragraph("a", "First"), paragraph("b", "Second")]);
  editor.commands.setTextSelection(2);
  const command = blockCommands.find((each) => each.id === "block.delete");
  if (!command) throw new Error("No command.");
  expect(offered(command, menuOf("b"))).toBe(true);
  await commands.run("block.delete", menuOf("a"));
  expect(texts(editor)).toEqual(["Second"]);
});

test("Delete from the keys acts in the pane the key was pressed in, with the same Note open in two panes", async () => {
  const blocks = [paragraph("a", "First"), paragraph("b", "Second")];
  const left = await editorWith(blocks);
  const right = await editorWith(blocks);
  left.commands.setTextSelection(2);
  right.commands.setTextSelection(left.state.doc.child(0).nodeSize + 2);
  // The key's context carries the editor it was pressed in; one that names none takes the first.
  const at = blockIn({ ...menuOf("b"), note: right });
  expect(at?.editor).toBe(right);
  expect(blockIn({ ...menuOf("b"), note: left })?.editor).toBe(left);
  expect(blockIn(menuOf("b"))?.editor).toBe(left);
  at?.editor.commands.deleteBlock();
  expect(texts(left)).toEqual(["First", "Second"]);
  expect(texts(right)).toEqual(["First"]);
});

test("a table's items act in the editor the menu was opened from, with the same Note open in two panes", async () => {
  const blocks = [paragraph("a", "First"), { ...emptyTable(2, 2), attrs: { id: "t" } }];
  const left = await editorWith(blocks);
  const right = await editorWith(blocks);
  const intoTable = left.state.doc.child(0).nodeSize + 4;
  const rows = (editor: Editor) => editor.state.doc.child(1).childCount;
  right.commands.setTextSelection(intoTable);
  const fromRight = { ...menuOf("t"), note: right };

  // The left pane's cursor is outside the table: the right pane's menu still lists the table's items.
  left.commands.setTextSelection(2);
  expect(idsOf(fromRight)).toContain("table.rowBelow");
  await commands.run("table.rowBelow", fromRight);
  expect([rows(left), rows(right)]).toEqual([2, 3]);

  // It is in another cell of the table: the row still goes in the right pane.
  left.commands.setTextSelection(intoTable);
  await commands.run("table.rowBelow", fromRight);
  expect([rows(left), rows(right)]).toEqual([2, 4]);
});

test("a menu that gives its own Delete deletes the Block it stands by, wherever the cursor is", async () => {
  const editor = await editorWith([paragraph("a", "First"), paragraph("b", "Second")]);
  editor.commands.setTextSelection(2);
  const second = editor.state.doc.child(0).nodeSize;
  await commands.run("block.delete", {
    ...menuOf("b"),
    here: { "block.delete": () => editor.commands.deleteBlock(second) },
  });
  expect(texts(editor)).toEqual(["First"]);
});

test("Delete is offered to no one outside the Note: a Block the window doesn't hold", async () => {
  const editor = await editorWith([paragraph("a", "First")]);
  const command = blockCommands.find((each) => each.id === "block.delete");
  if (!command) throw new Error("No command.");
  expect(offered(command, menuOf("gone"))).toBe(false);
  expect(editor.state.doc.childCount).toBe(1);
});
