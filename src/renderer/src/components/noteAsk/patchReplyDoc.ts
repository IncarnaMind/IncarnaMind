import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import type { NodeJSON } from "../../../../shared/blockJson";
import { withCitationGlue } from "../../editor/citationGlue";

const blockNodeCache = new WeakMap<NodeJSON, { schema: Schema; node: ProseMirrorNode }>();

function cachedNode(block: NodeJSON, schema: Schema): ProseMirrorNode {
  const hit = blockNodeCache.get(block);
  if (hit && hit.schema === schema) return hit.node;
  const glued = withCitationGlue([block])[0] ?? block;
  const node = schema.nodeFromJSON(glued);
  blockNodeCache.set(block, { schema, node });
  return node;
}

export function blocksToProseMirrorDoc(
  blocks: readonly NodeJSON[],
  schema: Schema,
): ProseMirrorNode {
  const effective = blocks.length > 0 ? blocks : [{ type: "paragraph" }];
  const children: ProseMirrorNode[] = new Array(effective.length);
  for (let i = 0; i < effective.length; i++) {
    const block = effective[i] as NodeJSON;
    if (block.type === "table" && Array.isArray(block.content) && schema.nodes.table) {
      const rows: ProseMirrorNode[] = new Array(block.content.length);
      for (let r = 0; r < block.content.length; r++) {
        rows[r] = cachedNode(block.content[r] as NodeJSON, schema);
      }
      children[i] = schema.nodes.table.create(block.attrs ?? null, Fragment.fromArray(rows));
    } else {
      children[i] = cachedNode(block, schema);
    }
  }
  const docType = schema.nodes.doc;
  if (!docType) return schema.nodeFromJSON({ type: "doc", content: withCitationGlue(effective) });
  return docType.create(null, Fragment.fromArray(children));
}

function patchTable(
  editor: Editor,
  tablePos: number,
  oldTable: ProseMirrorNode,
  newTable: ProseMirrorNode,
  noClaims: boolean,
): boolean {
  let start = 0;
  const minRows = Math.min(oldTable.childCount, newTable.childCount);
  let fromPos = tablePos + 1;
  while (start < minRows) {
    const oldRow = oldTable.child(start);
    const newRow = newTable.child(start);
    if (oldRow !== newRow && !oldRow.eq(newRow)) break;
    fromPos += oldRow.nodeSize;
    start++;
  }
  if (start === oldTable.childCount && start === newTable.childCount) return false;

  let oldEnd = oldTable.childCount;
  let newEnd = newTable.childCount;
  let toPos = tablePos + 1 + oldTable.content.size;
  while (oldEnd > start && newEnd > start) {
    const oldRow = oldTable.child(oldEnd - 1);
    const newRow = newTable.child(newEnd - 1);
    if (oldRow !== newRow && !oldRow.eq(newRow)) break;
    toPos -= oldRow.nodeSize;
    oldEnd--;
    newEnd--;
  }

  const replacement: ProseMirrorNode[] = [];
  for (let r = start; r < newEnd; r++) replacement.push(newTable.child(r));
  const tr = editor.state.tr
    .replaceWith(fromPos, toPos, Fragment.fromArray(replacement))
    .setMeta("addToHistory", false);
  if (noClaims) tr.setMeta("noClaims", true);
  editor.view.dispatch(tr);
  return true;
}

/**
 * Surgically patches `editor`'s document to match `nextDoc`, replacing only changed top-level
 * blocks or changed rows inside a growing table so existing DOM nodes and CitationViews stay put.
 */
export function patchReplyDoc(
  editor: Editor,
  nextDoc: ProseMirrorNode,
  options?: { noClaims?: boolean },
): boolean {
  const noClaims = options?.noClaims === true;
  const curDoc = editor.state.doc;
  let start = 0;
  const minChildren = Math.min(curDoc.childCount, nextDoc.childCount);
  let fromPos = 0;
  while (start < minChildren) {
    const oldChild = curDoc.child(start);
    const newChild = nextDoc.child(start);
    if (oldChild !== newChild && !oldChild.eq(newChild)) break;
    fromPos += oldChild.nodeSize;
    start++;
  }
  if (start === curDoc.childCount && start === nextDoc.childCount) return false;

  let curEnd = curDoc.childCount;
  let nextEnd = nextDoc.childCount;
  let toPos = curDoc.content.size;
  while (curEnd > start && nextEnd > start) {
    const oldChild = curDoc.child(curEnd - 1);
    const newChild = nextDoc.child(nextEnd - 1);
    if (oldChild !== newChild && !oldChild.eq(newChild)) break;
    toPos -= oldChild.nodeSize;
    curEnd--;
    nextEnd--;
  }

  if (curEnd - start === 1 && nextEnd - start === 1) {
    const oldBlock = curDoc.child(start);
    const newBlock = nextDoc.child(start);
    if (oldBlock.type.name === "table" && newBlock.type.name === "table") {
      return patchTable(editor, fromPos, oldBlock, newBlock, noClaims);
    }
  }

  const replacement: ProseMirrorNode[] = [];
  for (let i = start; i < nextEnd; i++) replacement.push(nextDoc.child(i));
  const tr = editor.state.tr
    .replaceWith(fromPos, toPos, Fragment.fromArray(replacement))
    .setMeta("addToHistory", false);
  if (noClaims) tr.setMeta("noClaims", true);
  editor.view.dispatch(tr);
  return true;
}
