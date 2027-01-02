import { Extension, isMacOS } from "@tiptap/core";
import { joinBackward, joinForward } from "@tiptap/pm/commands";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { blockLossesAs } from "./blockKindLoss";
import { VisibleTextSelection } from "./myNotes";
import { deletingSide, isProposalRejectShortcut } from "./selectContentBlock";

interface Line {
  node: ProseMirrorNode;
  pos: number;
}

function lineAt(node: ProseMirrorNode, pos: number, side: "first" | "last"): Line | null {
  while (!node.isTextblock) {
    if (node.isAtom || node.type.spec.isolating) return null;
    const child = side === "first" ? node.firstChild : node.lastChild;
    if (!child) return null;
    pos += side === "first" ? 1 : 1 + node.content.size - child.nodeSize;
    node = child;
  }
  return { node, pos };
}

function cutAt($cursor: ResolvedPos, side: "before" | "after"): ResolvedPos | null {
  if ($cursor.parent.type.spec.isolating) return null;
  for (let depth = $cursor.depth - 1; depth >= 0; depth--) {
    const parent = $cursor.node(depth);
    if (
      side === "before" ? $cursor.index(depth) > 0 : $cursor.indexAfter(depth) < parent.childCount
    )
      return $cursor.doc.resolve(
        side === "before" ? $cursor.before(depth + 1) : $cursor.after(depth + 1),
      );
    if (parent.type.spec.isolating) break;
  }
  return null;
}

function proposalAbove($pos: ResolvedPos) {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const proposal = readProposalAttribute($pos.node(depth).attrs[PROPOSAL_ATTRIBUTE]);
    if (proposal) return proposal;
  }
  return null;
}

function proposalAt(doc: ProseMirrorNode, pos: number) {
  return proposalAbove(doc.resolve(pos + 1));
}

function sameProposal(a: ReturnType<typeof proposalAt>, b: ReturnType<typeof proposalAt>): boolean {
  return !!a && !!b && a.id === b.id && a.request === b.request && a.kind === b.kind;
}

function carriesInsert(
  after: ProseMirrorNode,
  before: ProseMirrorNode,
  proposal: NonNullable<ReturnType<typeof proposalAt>>,
): boolean {
  const { marks } = before.type.schema;
  const generated = marks[GENERATED_MARK];
  const inserted = marks[PROPOSAL_INSERT_MARK];
  if (!generated || !inserted || !before.type.allowsMarkType(inserted)) return false;
  let ai = false;
  let textOnly = true;
  after.forEach((child) => {
    if (!child.isText) textOnly = false;
    else {
      const deletion = marks[PROPOSAL_DELETE_MARK]?.isInSet(child.marks);
      const insertion = inserted.isInSet(child.marks);
      const ref = insertion ? readProposalRef(insertion.attrs) : null;
      if (deletion || (insertion && (ref?.id !== proposal.id || ref.request !== proposal.request)))
        textOnly = false;
      if (generated.isInSet(child.marks) || insertion) ai = true;
    }
  });
  return textOnly && ai;
}

function losesAtJoin(doc: ProseMirrorNode, before: Line, after: Line, siblings: boolean): boolean {
  if (!before.node.content.size || !after.node.content.size) return false;
  const left = proposalAt(doc, before.pos);
  const right = proposalAt(doc, after.pos);
  const same = sameProposal(left, right);
  if (
    blockLossesAs(after.node, before.node.type).some(
      (loss) => !(same && loss.kind === "attribute" && loss.name === PROPOSAL_ATTRIBUTE),
    )
  )
    return true;
  if (same || (!left && !right)) return false;
  if (left) return true;
  return right?.kind !== "insert" || !siblings || !carriesInsert(after.node, before.node, right);
}

function joinsLines(
  view: EditorView,
  side: "before" | "after",
  before: Line,
  after: Line,
): boolean {
  let transaction: Transaction | undefined;
  const join = side === "before" ? joinBackward : joinForward;
  join(
    view.state,
    (tr) => {
      transaction = tr;
    },
    view,
  );
  if (!transaction?.docChanged) return false;
  const inside = (line: Line) => line.pos + 1 + Math.floor(line.node.content.size / 2);
  const left = transaction.doc.resolve(transaction.mapping.map(inside(before)));
  const right = transaction.doc.resolve(transaction.mapping.map(inside(after)));
  if (left.parent === right.parent) return true;
  const proposal = proposalAt(view.state.doc, after.pos);
  return proposal !== null && !sameProposal(proposal, proposalAbove(right));
}

function collapsed(view: EditorView, side: "before" | "after"): boolean {
  const selection = view.state.selection;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const $cursor = selection.$cursor;
  if (!$cursor?.parent.isTextblock) return false;
  if (
    side === "before"
      ? $cursor.parentOffset !== 0
      : $cursor.parentOffset !== $cursor.parent.content.size
  )
    return false;
  const cut = cutAt($cursor, side);
  if (!cut?.nodeBefore || !cut.nodeAfter) return false;
  const before = lineAt(cut.nodeBefore, cut.pos - cut.nodeBefore.nodeSize, "last");
  const after = lineAt(cut.nodeAfter, cut.pos, "first");
  if (!before || !after) return false;
  const siblings = cut.nodeBefore.isTextblock && cut.nodeAfter.isTextblock;
  if (!losesAtJoin(view.state.doc, before, after, siblings)) return false;
  // The list keymap cuts the following line into its last item before joining it.
  const followsList =
    side === "before" && cut.nodeBefore.type.isInGroup("list") && cut.nodeAfter.isTextblock;
  if (!followsList && !joinsLines(view, side, before, after)) return false;
  const at = side === "before" ? before.pos + 1 + before.node.content.size : after.pos + 1;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, at)).scrollIntoView(),
  );
  return true;
}

function selected(view: EditorView): boolean {
  const { state } = view;
  const selection = state.selection;
  if (
    !(selection instanceof TextSelection) ||
    selection instanceof VisibleTextSelection ||
    selection.empty
  )
    return false;
  const { $from, $to } = selection;
  if (!$from.parent.isTextblock || !$to.parent.isTextblock || $from.sameParent($to)) return false;
  let lines = 0;
  let unsupported = false;
  const middle: { from: number; to: number }[] = [];
  state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
    if (node.isTextblock && (pos === $from.before() || pos === $to.before())) {
      lines++;
      return false;
    }
    if (node.isBlock && pos >= $from.pos && pos + node.nodeSize <= $to.pos) {
      const $at = state.doc.resolve(pos);
      const index = $at.index();
      const role = node.type.spec.tableRole;
      if (
        role !== "cell" &&
        role !== "header_cell" &&
        role !== "row" &&
        $at.parent.canReplace(index, index + 1)
      ) {
        middle.push({ from: pos, to: pos + node.nodeSize });
        return false;
      }
      if (node.isTextblock) {
        if (node.content.size) middle.push({ from: pos + 1, to: pos + node.nodeSize - 1 });
        return false;
      }
      if (node.isAtom) {
        unsupported = true;
        return false;
      }
    }
    return true;
  });
  if (lines !== 2 || unsupported) return false;
  const depth = $from.depth - 1;
  const siblings = $from.depth === $to.depth && $from.node(depth) === $to.node(depth);
  const before: Line = {
    node: $from.parent.copy($from.parent.content.cut(0, $from.parentOffset)),
    pos: $from.before(),
  };
  const after: Line = {
    node: $to.parent.copy($to.parent.content.cut($to.parentOffset)),
    pos: $to.before(),
  };
  if (!losesAtJoin(state.doc, before, after, siblings)) return false;
  const undo = yUndoPluginKey.getState(state)?.undoManager;
  undo?.stopCapturing();
  const tr = state.tr;
  for (const range of middle.reverse()) tr.delete(range.from, range.to);
  tr.delete(tr.mapping.map($to.start()), tr.mapping.map($to.pos));
  tr.delete(tr.mapping.map($from.pos), tr.mapping.map($from.end()));
  view.dispatch(
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map($from.pos))).scrollIntoView(),
  );
  undo?.stopCapturing();
  return true;
}

export { collapsed as losslessDeleteCollapsed, selected as losslessDeleteSelected };

export const LosslessJoin = Extension.create({
  name: "losslessJoin",
  priority: 1024,
  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        key: new PluginKey("losslessJoin"),
        props: {
          handleKeyDown(view, event) {
            if (!editor.isEditable || view.composing || event.isComposing || event.keyCode === 229)
              return false;
            if (isProposalRejectShortcut(view.state, event, isMacOS())) return false;
            const side = deletingSide(event, isMacOS());
            return side === null ? false : selected(view) || collapsed(view, side);
          },
        },
      }),
    ];
  },
});
