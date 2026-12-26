import * as Y from "yjs";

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
function undoMayDelete(item: Y.Item, step?: Y.UndoManager["undoStack"][number]): boolean {
  if (!(item.content instanceof Y.ContentType)) return true;
  const type = item.content.type;
  if (type instanceof Y.XmlElement) {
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

export function noteUndoManager(
  scope: ConstructorParameters<typeof Y.UndoManager>[0],
  options: NonNullable<ConstructorParameters<typeof Y.UndoManager>[1]>,
): Y.UndoManager {
  let steps: Y.UndoManager["undoStack"] = [];
  const manager = new Y.UndoManager(scope, {
    ...options,
    deleteFilter: (item) =>
      undoMayDelete(
        item,
        steps.findLast((step) => Y.isDeleted(step.insertions, item.id)),
      ),
  });
  const undo = manager.undo.bind(manager);
  const redo = manager.redo.bind(manager);
  manager.undo = () => {
    steps = [...manager.undoStack];
    try {
      return undo();
    } finally {
      steps = [];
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
