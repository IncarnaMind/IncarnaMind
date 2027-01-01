import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { defaultDeleteFilter, defaultProtectedNodes } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import {
  BLOCK_ID_ATTRIBUTE,
  COMMENT_MARK,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  type MindComment,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { keyedMarkOf } from "../../src/shared/markKeys";
import { mindCommentsOf } from "../../src/shared/mindComments";
import { decideProposals, outOfDateProposals, pendingProposals } from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { connectToMind, FROM_CORE, type MindClient } from "./mindClient";
import { readMind } from "./minds";

type UndoStep = Y.UndoManager["undoStack"][number];

/**
 * Pure-Yjs mirror of `src/renderer/src/editor/othersWords.ts` (`stepsWrittenIn`):
 * drops local undo/redo steps that inserted a block into which remote (`FROM_CORE`) edits later
 * added or removed words/blocks, whenever Undo would delete that block.
 */
function guardOthersWords(doc: Y.Doc, history: Y.UndoManager): () => void {
  const note = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const touched = new Set<UndoStep>();
  const filter = (item: Y.Item) =>
    !item.deleted && defaultDeleteFilter(item, defaultProtectedNodes);

  const written = (events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction) => {
    if (transaction.origin !== FROM_CORE) return;
    const steps = [...history.undoStack, ...history.redoStack];
    if (steps.length === 0) return;
    const from = (item: Y.Item | null) => {
      for (let at = item; at; at = at.parent instanceof Y.AbstractType ? at.parent._item : null) {
        const { id } = at;
        const by = steps.filter((step) => !touched.has(step) && Y.isDeleted(step.insertions, id));
        if (by.length > 0 && filter(at)) for (const step of by) touched.add(step);
      }
    };
    for (const event of events) {
      if (event.target instanceof Y.Text) {
        if (event.delta.some((op) => op.insert !== undefined || op.delete !== undefined)) {
          from(event.target._item);
        }
        continue;
      }
      const { added, deleted } = event.changes;
      for (const item of [...added, ...deleted]) from(item);
    }
  };

  const settled = () => {
    if (touched.size === 0) return;
    const drop = new Set(touched);
    touched.clear();
    history.undoStack = history.undoStack.filter((s) => !drop.has(s));
    history.redoStack = history.redoStack.filter((s) => !drop.has(s));
  };

  note.observeDeep(written);
  doc.on("afterTransaction", settled);
  return () => {
    note.unobserveDeep(written);
    doc.off("afterTransaction", settled);
  };
}

export interface WindowSnapshot {
  json: JSONContent;
  acceptedText: string;
  allText: string;
  comments: MindComment[];
  pendingProposalIds: string[];
  outOfDateProposalIds: string[];
}

export interface AtOnceWindow {
  readonly label: "win1" | "win2";
  readonly origin: symbol;
  readonly client: MindClient;
  readonly history: Y.UndoManager;
  close(): void;
  goOffline(): void;
  goOnline(): Promise<void>;
  settled(): Promise<void>;
  snapshot(): WindowSnapshot;
  listParagraphs(): { id: string; text: string; element: Y.XmlElement }[];
  listTables(): { id: string; element: Y.XmlElement }[];
  typeInParagraph(blockId: string, text: string): boolean;
  appendParagraph(text: string): string;
  formatParagraph(blockId: string, mark: "bold" | "italic"): boolean;
  insertTable(rows: [string, string][]): string;
  editTableCell(tableId: string, rowIndex: number, colIndex: number, text: string): boolean;
  addTableRow(tableId: string, cells: [string, string]): boolean;
  addComment(blockId: string, comment: MindComment): boolean;
  replyComment(commentId: string, replyText: string, createdAt: string): boolean;
  resolveComment(commentId: string, resolvedAt: string): boolean;
  deleteComment(commentId: string): boolean;
  decideProposals(outcome: "accept" | "reject", scope: "all" | "one", pickIndex?: number): number;
  undo(): boolean;
  redo(): boolean;
}

function xmlTextPlain(text: Y.XmlText): string {
  return (text.toDelta() as { insert?: unknown }[])
    .map((run) => (typeof run.insert === "string" ? run.insert : ""))
    .join("");
}

/** Accepted text of a Y.XmlFragment: ignores unaccepted `proposalInsert` text and blocks. */
export function acceptedTextOf(blocks: Y.XmlFragment): string {
  const lines: string[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const prop = child.getAttribute("proposal") as { kind?: string } | undefined;
      if (prop?.kind === "insert") continue;
      if (child.nodeName === "paragraph" || child.nodeName === "heading") {
        let line = "";
        for (const inner of child.toArray()) {
          if (inner instanceof Y.XmlText) {
            for (const run of inner.toDelta() as {
              insert?: unknown;
              attributes?: Record<string, unknown>;
            }[]) {
              const attrs = run.attributes ?? {};
              const isIns = Object.keys(attrs).some(
                (k) => attrs[k] != null && keyedMarkOf(k) === PROPOSAL_INSERT_MARK,
              );
              if (isIns) continue;
              if (typeof run.insert === "string") line += run.insert;
            }
          }
        }
        lines.push(line);
      } else {
        visit(child);
      }
    }
  };
  visit(blocks);
  return lines.join("\n");
}

/** Full visible text including pending insertions/deletions (for leak/token checks). */
export function allTextOf(blocks: Y.XmlFragment): string {
  const doc = readMind({ blocks });
  return doc.textBetween(0, doc.content.size, "\n", " ");
}

export function snapshotOfDoc(doc: Y.Doc): WindowSnapshot {
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const pmDoc = readMind({ blocks });
  const pending = pendingProposals(blocks)
    .map((p) => p.id)
    .sort();
  const stale = [...outOfDateProposals(blocks)].sort();
  const comments = [...mindCommentsOf(doc)].sort((a, b) => a.id.localeCompare(b.id));
  return {
    json: pmDoc.toJSON(),
    acceptedText: acceptedTextOf(blocks),
    allText: allTextOf(blocks),
    comments,
    pendingProposalIds: pending,
    outOfDateProposalIds: stale,
  };
}

function findBlockById(blocks: Y.XmlFragment, blockId: string): Y.XmlElement | null {
  for (const child of blocks.toArray()) {
    if (child instanceof Y.XmlElement && child.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) {
      return child;
    }
  }
  return null;
}

function hasPendingProposalMark(el: Y.XmlElement): boolean {
  if (el.getAttribute("proposal")) return true;
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
        for (const [k, v] of Object.entries(run.attributes ?? {})) {
          if (v == null) continue;
          const base = keyedMarkOf(k);
          if (base === PROPOSAL_INSERT_MARK || base === PROPOSAL_DELETE_MARK) return true;
        }
      }
    }
  }
  return false;
}

export async function openAtOnceWindow(
  core: Core,
  mindId: string,
  label: "win1" | "win2",
): Promise<AtOnceWindow> {
  const client = await connectToMind(core, mindId);
  const origin = Symbol(label);
  const history = withProposalUndo(
    new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([origin]),
      deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
      captureTimeout: 0,
    }),
  );
  const unguard = guardOthersWords(client.doc, history);

  const runLocal = <T>(fn: () => T): T => {
    history.stopCapturing();
    let result!: T;
    client.doc.transact(() => {
      result = fn();
    }, origin);
    history.stopCapturing();
    return result;
  };

  return {
    label,
    origin,
    client,
    history,
    close() {
      unguard();
      history.destroy();
      client.doc.destroy();
    },
    goOffline: () => client.goOffline(),
    goOnline: () => client.goOnline(),
    settled: () => client.settled(),
    snapshot: () => snapshotOfDoc(client.doc),
    listParagraphs() {
      const out: { id: string; text: string; element: Y.XmlElement }[] = [];
      for (const child of client.blocks.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName !== "paragraph") continue;
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof id !== "string" || !id) continue;
        const txt = child
          .toArray()
          .filter((c): c is Y.XmlText => c instanceof Y.XmlText)
          .map(xmlTextPlain)
          .join("");
        out.push({ id, text: txt, element: child });
      }
      return out;
    },
    listTables() {
      const out: { id: string; element: Y.XmlElement }[] = [];
      for (const child of client.blocks.toArray()) {
        if (!(child instanceof Y.XmlElement) || child.nodeName !== "table") continue;
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof id === "string" && id) out.push({ id, element: child });
      }
      return out;
    },
    typeInParagraph(blockId, text) {
      const el = findBlockById(client.blocks, blockId);
      if (el?.nodeName !== "paragraph") return false;
      if (hasPendingProposalMark(el)) return false;
      return runLocal(() => {
        let textNode = el.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
        if (!textNode) {
          textNode = new Y.XmlText();
          el.insert(0, [textNode]);
        }
        textNode.insert(textNode.length, text);
        return true;
      });
    },
    appendParagraph(text) {
      const id = randomUUID();
      runLocal(() => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
        p.insert(0, [new Y.XmlText(text)]);
        client.blocks.push([p]);
      });
      return id;
    },
    formatParagraph(blockId, mark) {
      const el = findBlockById(client.blocks, blockId);
      if (el?.nodeName !== "paragraph" || hasPendingProposalMark(el)) return false;
      const textNode = el.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      if (!textNode || textNode.length < 3) return false;
      return runLocal(() => {
        const len = Math.min(4, textNode.length);
        textNode.format(0, len, { [mark]: {} });
        return true;
      });
    },
    insertTable(rows) {
      const id = randomUUID();
      runLocal(() => {
        const table = new Y.XmlElement("table");
        table.setAttribute(BLOCK_ID_ATTRIBUTE, id);
        client.blocks.push([table]);
        for (const [c0, c1] of rows) {
          const row = new Y.XmlElement("tableRow");
          table.push([row]);
          for (const val of [c0, c1]) {
            const cell = new Y.XmlElement("tableCell");
            row.push([cell]);
            (cell as unknown as Y.XmlElement<Record<string, number>>).setAttribute("colspan", 1);
            (cell as unknown as Y.XmlElement<Record<string, number>>).setAttribute("rowspan", 1);
            const p = new Y.XmlElement("paragraph");
            cell.insert(0, [p]);
            p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
            p.insert(0, [new Y.XmlText(val)]);
          }
        }
      });
      return id;
    },
    editTableCell(tableId, rowIndex, colIndex, text) {
      const table = findBlockById(client.blocks, tableId);
      if (table?.nodeName !== "table") return false;
      const rows = table.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      const row = rows[rowIndex];
      if (!row || row.getAttribute("proposal")) return false;
      const cells = row.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      const cell = cells[colIndex];
      if (!cell || cell.getAttribute("proposal")) return false;
      const p = cell.toArray().find((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      if (!p || hasPendingProposalMark(p)) return false;
      return runLocal(() => {
        let textNode = p.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
        if (!textNode) {
          textNode = new Y.XmlText();
          p.insert(0, [textNode]);
        }
        textNode.insert(textNode.length, text);
        return true;
      });
    },
    addTableRow(tableId, cells) {
      const table = findBlockById(client.blocks, tableId);
      if (table?.nodeName !== "table") return false;
      // Only add a row when table has no pending structural row/col proposals.
      const rows = table.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      if (rows.some((r) => Boolean(r.getAttribute("proposal")))) return false;
      const firstCells = rows[0]
        ?.toArray()
        .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      const width = firstCells?.length ?? cells.length;
      if (width < 2) return false;
      return runLocal(() => {
        const row = new Y.XmlElement("tableRow");
        table.push([row]);
        for (let i = 0; i < width; i++) {
          const cell = new Y.XmlElement("tableCell");
          row.push([cell]);
          (cell as unknown as Y.XmlElement<Record<string, number>>).setAttribute("colspan", 1);
          (cell as unknown as Y.XmlElement<Record<string, number>>).setAttribute("rowspan", 1);
          const p = new Y.XmlElement("paragraph");
          cell.insert(0, [p]);
          p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
          p.insert(0, [new Y.XmlText(cells[i] ?? "")]);
        }
        return true;
      });
    },
    addComment(blockId, comment) {
      const el = findBlockById(client.blocks, blockId);
      if (!el) return false;
      const textNode = el.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      if (!textNode || textNode.length < 2) return false;
      return runLocal(() => {
        textNode.format(0, Math.min(5, textNode.length), {
          [COMMENT_MARK]: { id: comment.id },
        });
        client.doc.getMap(MIND_COMMENTS_FIELD).set(comment.id, comment);
        return true;
      });
    },
    replyComment(commentId, replyText, createdAt) {
      const comments = client.doc.getMap<MindComment>(MIND_COMMENTS_FIELD);
      const existing = comments.get(commentId);
      if (!existing) return false;
      return runLocal(() => {
        comments.set(commentId, {
          ...existing,
          replies: [
            ...existing.replies,
            { id: randomUUID(), author: null, createdAt, text: replyText },
          ],
        });
        return true;
      });
    },
    resolveComment(commentId, resolvedAt) {
      const comments = client.doc.getMap<MindComment>(MIND_COMMENTS_FIELD);
      const existing = comments.get(commentId);
      if (!existing || existing.resolvedAt) return false;
      return runLocal(() => {
        comments.set(commentId, { ...existing, resolvedAt });
        return true;
      });
    },
    deleteComment(commentId) {
      const comments = client.doc.getMap<MindComment>(MIND_COMMENTS_FIELD);
      if (!comments.has(commentId)) return false;
      return runLocal(() => {
        comments.delete(commentId);
        return true;
      });
    },
    decideProposals(outcome, scope, pickIndex = 0) {
      const open = pendingProposals(client.blocks);
      if (open.length === 0) return 0;
      const stale = outcome === "accept" ? outOfDateProposals(client.blocks) : new Set<string>();
      const eligible = open.filter((p) => !stale.has(p.id));
      if (eligible.length === 0) return 0;
      const targetId = eligible[pickIndex % eligible.length]?.id;
      let count = 0;
      runLocal(() => {
        const resolved = decideProposals(
          client.blocks,
          (ref) => (scope === "all" ? true : ref.id === targetId),
          outcome,
        );
        count = resolved.length;
      });
      return count;
    },
    undo() {
      if (history.undoStack.length === 0) return false;
      return history.undo() !== null;
    },
    redo() {
      if (history.redoStack.length === 0) return false;
      return history.redo() !== null;
    },
  };
}
