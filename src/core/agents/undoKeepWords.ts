import * as Y from "yjs";
import { withProposalUndo } from "../../shared/proposalUndo";

function hasContent(node: Y.XmlElement | Y.XmlText): boolean {
  if (node instanceof Y.XmlText) return node.length > 0;
  if (node.length === 0)
    return !["paragraph", "heading", "tableCell", "tableHeader"].includes(node.nodeName);
  return node
    .toArray()
    .some((child) =>
      child instanceof Y.XmlElement || child instanceof Y.XmlText ? hasContent(child) : true,
    );
}

/** Keeps a container while it still holds words or Blocks that Undo did not remove. */
function undoMayDelete(
  item: Y.Item,
  protectedCells: ReadonlySet<Y.XmlElement>,
  step?: Y.UndoManager["undoStack"][number],
): boolean {
  if (
    item.parentSub !== null &&
    item.parent instanceof Y.XmlElement &&
    item.parent._item &&
    step &&
    Y.isDeleted(step.insertions, item.parent._item.id)
  )
    return false;
  if (!(item.content instanceof Y.ContentType)) return true;
  const type = item.content.type;
  if (type instanceof Y.XmlElement) {
    if (protectedCells.has(type)) return false;
    if (type.nodeName === "tableRow") return !hasContent(type);
    const row = type.parent;
    if (
      (type.nodeName === "tableCell" || type.nodeName === "tableHeader") &&
      row instanceof Y.XmlElement &&
      row._item &&
      step &&
      Y.isDeleted(step.insertions, row._item.id)
    )
      return false;
    const parent = type.parent;
    if (
      type.nodeName === "paragraph" &&
      parent instanceof Y.XmlElement &&
      protectedCells.has(parent) &&
      parent.length === 1
    )
      return false;
    if (
      type.nodeName === "paragraph" &&
      parent instanceof Y.XmlElement &&
      ["tableCell", "tableHeader"].includes(parent.nodeName) &&
      parent.length === 1 &&
      parent.parent instanceof Y.XmlElement &&
      parent.parent._item &&
      step &&
      Y.isDeleted(step.insertions, parent.parent._item.id)
    )
      return false;
  }
  return !(type instanceof Y.Text || type instanceof Y.XmlElement) || type.length === 0;
}

function hasUserContent(
  type: Y.XmlElement | Y.XmlText,
  step: Y.UndoManager["undoStack"][number],
): boolean {
  for (let item = type._start; item; item = item.right) {
    if (item.deleted) continue;
    if (!Y.isDeleted(step.insertions, item.id) && item.countable) return true;
    if (
      item.content instanceof Y.ContentType &&
      (item.content.type instanceof Y.XmlElement || item.content.type instanceof Y.XmlText) &&
      hasUserContent(item.content.type, step)
    )
      return true;
  }
  return false;
}

function cellsToKeep(
  manager: Y.UndoManager,
  step: Y.UndoManager["undoStack"][number],
): Set<Y.XmlElement> {
  const tables = new Map<Y.XmlElement, Y.XmlElement[]>();
  manager.doc.transact((transaction) => {
    Y.iterateDeletedStructs(transaction, step.insertions, (item) => {
      if (!(item instanceof Y.Item && item.content instanceof Y.ContentType)) return;
      const cell = item.content.type;
      if (!(cell instanceof Y.XmlElement) || !["tableCell", "tableHeader"].includes(cell.nodeName))
        return;
      const row = cell.parent;
      if (
        !(row instanceof Y.XmlElement) ||
        !row._item ||
        Y.isDeleted(step.insertions, row._item.id)
      )
        return;
      const table = row.parent;
      if (!(table instanceof Y.XmlElement) || table.nodeName !== "table") return;
      const cells = tables.get(table) ?? [];
      cells.push(cell);
      tables.set(table, cells);
    });
  });
  const kept = new Set<Y.XmlElement>();
  for (const cells of tables.values()) {
    if (cells.some((cell) => hasUserContent(cell, step))) for (const cell of cells) kept.add(cell);
  }
  return kept;
}

export function noteUndoManager(
  scope: ConstructorParameters<typeof Y.UndoManager>[0],
  options: NonNullable<ConstructorParameters<typeof Y.UndoManager>[1]>,
): Y.UndoManager {
  let steps: Y.UndoManager["undoStack"] = [];
  let protectedCells = new Set<Y.XmlElement>();
  const manager = withProposalUndo(
    new Y.UndoManager(scope, {
      ...options,
      deleteFilter: (item) =>
        undoMayDelete(
          item,
          protectedCells,
          steps.findLast((step) => Y.isDeleted(step.insertions, item.id)),
        ),
    }),
  );
  const undo = manager.undo.bind(manager);
  const redo = manager.redo.bind(manager);
  manager.undo = () => {
    steps = [...manager.undoStack];
    try {
      const step = steps.at(-1);
      protectedCells = step ? cellsToKeep(manager, step) : new Set();
      return undo();
    } finally {
      steps = [];
      protectedCells.clear();
    }
  };
  manager.redo = () => {
    steps = [...manager.redoStack];
    try {
      return redo();
    } finally {
      steps = [];
    }
  };
  return manager;
}
