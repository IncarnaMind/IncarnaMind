/**
 * Demotes an absorbed Word table/row/cell Proposal (`word:`) when the User types inside it or
 * inserts a row into a whole-tracked table, moving the Proposal onto untouched sibling rows or
 * inline runs so User-typed words stay their own on Reject, Clean Copy, and Word export (#5192).
 */
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { ReplaceAroundStep, type Step } from "@tiptap/pm/transform";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  WORD_ATOM_NODE,
  WORD_CHANGE_ID,
} from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";
import { isWordTableOwnRow } from "../../../shared/tableRows";

export interface EditRange {
  from: number;
  to: number;
  pureInsert?: boolean;
}

/** Whether `step` only rewrites a node's attributes/type (`setNodeMarkup`), inserting no content. */
export const isMarkupOnlyStep = (step: Step | undefined): boolean =>
  step instanceof ReplaceAroundStep &&
  step.gapFrom === step.from + 1 &&
  step.gapTo === step.to - 1 &&
  step.slice.size === 2 &&
  step.insert === 1;

const isWordProposal = (node: ProseMirrorNode): ProposalAttribute | null => {
  const attr = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
  return attr?.id.startsWith(WORD_CHANGE_ID) ? attr : null;
};

const withoutProposal = (attrs: Record<string, unknown>): Record<string, unknown> => ({
  ...attrs,
  [PROPOSAL_ATTRIBUTE]: null,
});

const overlaps = (from: number, to: number, ranges: readonly EditRange[]): boolean =>
  ranges.some((r) => r.from < to && r.to > from);

function subtractRanges(from: number, to: number, exclude: readonly EditRange[]): EditRange[] {
  let spans: EditRange[] = [{ from, to }];
  for (const cut of exclude) {
    if (cut.from >= to || cut.to <= from) continue;
    spans = spans.flatMap((span) => {
      if (cut.from >= span.to || cut.to <= span.from) return [span];
      const out: EditRange[] = [];
      if (cut.from > span.from) out.push({ from: span.from, to: cut.from });
      if (cut.to < span.to) out.push({ from: cut.to, to: span.to });
      return out;
    });
  }
  return spans;
}

function markUntouchedInline(
  node: ProseMirrorNode,
  nodePos: number,
  attr: ProposalAttribute,
  inserted: readonly EditRange[],
  markType: MarkType,
  propMarks: readonly MarkType[],
  generatedMark: MarkType | undefined,
  tr: Transaction,
): void {
  const mark = markType.create({
    id: attr.id,
    request: attr.request,
    target: attr.target ?? null,
  });
  const walk = (parent: ProseMirrorNode, parentStart: number) => {
    let offset = 0;
    parent.forEach((child) => {
      const pos = parentStart + offset;
      offset += child.nodeSize;
      if (child.type.name === "table") {
        if (
          !overlaps(pos, pos + child.nodeSize, inserted) &&
          child.attrs[PROPOSAL_ATTRIBUTE] == null
        ) {
          tr.setNodeMarkup(pos, undefined, { ...child.attrs, [PROPOSAL_ATTRIBUTE]: { ...attr } });
        }
        return;
      }
      if (child.type.name === "tableCell" || child.type.name === "tableHeader") {
        const cellOwn = readProposalAttribute(child.attrs[PROPOSAL_ATTRIBUTE]);
        if (cellOwn && cellOwn.id !== attr.id && cellOwn.kind === "insert") return;
      }
      if (child.isText) {
        if (
          propMarks.some((type) => Boolean(type.isInSet(child.marks))) ||
          (generatedMark && Boolean(generatedMark.isInSet(child.marks)))
        )
          return;
        for (const span of subtractRanges(pos, pos + child.nodeSize, inserted)) {
          tr.addMark(span.from, span.to, mark);
        }
        return;
      }
      if (child.isInline) {
        if (overlaps(pos, pos + child.nodeSize, inserted)) return;
        if (!(PROPOSAL_ATTRIBUTE in child.attrs) || child.attrs[PROPOSAL_ATTRIBUTE] != null) return;
        if (
          child.type.name === WORD_ATOM_NODE &&
          (child.attrs.kind === "deletion" || child.attrs.kind === "insertion")
        )
          return;
        tr.setNodeMarkup(pos, undefined, { ...child.attrs, [PROPOSAL_ATTRIBUTE]: { ...attr } });
        return;
      }
      walk(child, pos + 1);
    });
  };
  walk(node, nodePos + 1);
}

/** Demotes a `word:` Proposal on a `table`, `tableRow`, or `tableCell`/`tableHeader` touched by `inserted`. */
export function demoteWordTableProposals(
  state: EditorState,
  inserted: readonly EditRange[],
  existing: Transaction | null,
): Transaction | null {
  if (inserted.length === 0) return existing;
  const insMark = state.schema.marks[PROPOSAL_INSERT_MARK];
  const delMark = state.schema.marks[PROPOSAL_DELETE_MARK];
  if (!insMark || !delMark) return existing;
  const propMarks = [insMark, delMark];
  const generatedMark = state.schema.marks[GENERATED_MARK];

  let tr = existing;
  const ensureTr = () => {
    tr ??= state.tr;
    return tr;
  };
  const handled = new Set<number>();

  for (const range of inserted) {
    const pos = Math.min(range.from, state.doc.content.size);
    const $pos = state.doc.resolve(pos);

    // Check if the inserted range itself is a new row inside a `word:` tracked `table`.
    if ($pos.parent.type.name === "table") {
      if (!range.pureInsert) continue;
      const tablePos = $pos.before($pos.depth);
      const table = $pos.parent;
      const tableAttr = isWordProposal(table);
      if (tableAttr && !handled.has(tablePos)) {
        handled.add(tablePos);
        const edit = ensureTr();
        const markType = tableAttr.kind === "insert" ? insMark : delMark;
        edit.setNodeMarkup(tablePos, undefined, withoutProposal(table.attrs));
        let rowOffset = 0;
        table.forEach((row) => {
          const rowPos = tablePos + 1 + rowOffset;
          rowOffset += row.nodeSize;
          if (overlaps(rowPos, rowPos + row.nodeSize, inserted)) return;
          const rowOwn = readProposalAttribute(row.attrs[PROPOSAL_ATTRIBUTE]);
          if (!isWordTableOwnRow(rowOwn, tableAttr.id)) return;
          if (rowOwn === null) {
            edit.setNodeMarkup(rowPos, undefined, {
              ...row.attrs,
              [PROPOSAL_ATTRIBUTE]: { ...tableAttr },
            });
          } else if (rowOwn.id !== tableAttr.id) {
            markUntouchedInline(
              row,
              rowPos,
              tableAttr,
              inserted,
              markType,
              propMarks,
              generatedMark,
              edit,
            );
          }
        });
      }
      continue;
    }

    // Walk up within the innermost enclosing table only (never past a nested table boundary).
    let cellDepth = -1;
    let rowDepth = -1;
    let tableDepth = -1;
    for (let d = $pos.depth; d >= 1; d--) {
      const name = $pos.node(d).type.name;
      if ((name === "tableCell" || name === "tableHeader") && cellDepth < 0) cellDepth = d;
      else if (name === "tableRow" && rowDepth < 0) rowDepth = d;
      else if (name === "table") {
        tableDepth = d;
        break;
      }
    }
    if (tableDepth < 0) continue;

    const tablePos = $pos.before(tableDepth);
    const table = $pos.node(tableDepth);
    const tableAttr = isWordProposal(table);
    if (tableAttr && !handled.has(tablePos)) {
      handled.add(tablePos);
      const edit = ensureTr();
      const markType = tableAttr.kind === "insert" ? insMark : delMark;
      edit.setNodeMarkup(tablePos, undefined, withoutProposal(table.attrs));
      let rowOffset = 0;
      table.forEach((row) => {
        const rowPos = tablePos + 1 + rowOffset;
        rowOffset += row.nodeSize;
        const rowOwn = readProposalAttribute(row.attrs[PROPOSAL_ATTRIBUTE]);
        if (!isWordTableOwnRow(rowOwn, tableAttr.id)) return;
        if (overlaps(rowPos, rowPos + row.nodeSize, inserted)) {
          markUntouchedInline(
            row,
            rowPos,
            tableAttr,
            inserted,
            markType,
            propMarks,
            generatedMark,
            edit,
          );
        } else if (rowOwn === null) {
          edit.setNodeMarkup(rowPos, undefined, {
            ...row.attrs,
            [PROPOSAL_ATTRIBUTE]: { ...tableAttr },
          });
        } else if (rowOwn.id !== tableAttr.id) {
          markUntouchedInline(
            row,
            rowPos,
            tableAttr,
            inserted,
            markType,
            propMarks,
            generatedMark,
            edit,
          );
        }
      });
    }

    if (rowDepth >= 0) {
      const rowPos = $pos.before(rowDepth);
      const row = $pos.node(rowDepth);
      const rowAttr = isWordProposal(row);
      if (rowAttr && !handled.has(rowPos)) {
        handled.add(rowPos);
        const edit = ensureTr();
        const markType = rowAttr.kind === "insert" ? insMark : delMark;
        edit.setNodeMarkup(rowPos, undefined, withoutProposal(row.attrs));
        markUntouchedInline(
          row,
          rowPos,
          rowAttr,
          inserted,
          markType,
          propMarks,
          generatedMark,
          edit,
        );
      }
    }

    if (cellDepth >= 0) {
      const cellPos = $pos.before(cellDepth);
      const cell = $pos.node(cellDepth);
      const cellAttr = isWordProposal(cell);
      if (cellAttr && !handled.has(cellPos)) {
        const edit = ensureTr();
        const markType = cellAttr.kind === "insert" ? insMark : delMark;
        let rowOffset = 0;
        table.forEach((row) => {
          const rowStart = tablePos + 1 + rowOffset + 1;
          rowOffset += row.nodeSize;
          let cellOffset = 0;
          row.forEach((eachCell) => {
            const eachPos = rowStart + cellOffset;
            cellOffset += eachCell.nodeSize;
            const own = isWordProposal(eachCell);
            if (!own || own.id !== cellAttr.id || handled.has(eachPos)) return;
            handled.add(eachPos);
            edit.setNodeMarkup(eachPos, undefined, withoutProposal(eachCell.attrs));
            markUntouchedInline(
              eachCell,
              eachPos,
              own,
              inserted,
              markType,
              propMarks,
              generatedMark,
              edit,
            );
          });
        });
      }
    }
  }

  return tr?.docChanged ? tr : existing;
}
