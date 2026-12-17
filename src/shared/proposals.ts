/**
 * Proposals in a Mind's Yjs document (see `PROPOSAL_INSERT_MARK` in
 * core/api.ts): reading them, and accepting or rejecting them. One
 * definition for the core, which resolves them in a Mind that isn't open,
 * and the editor, which resolves them in its own copy of the document, so
 * that its Undo takes them back.
 *
 * Accepting a Proposal keeps the words it adds (their mark goes) and deletes
 * the words it removes; a Block or inline node it adds loses its attribute,
 * and one it removes is deleted. Rejecting does the opposite. Nothing else in
 * the Mind changes. A Proposal out of date (`outOfDateProposals`) is never
 * accepted: the text it would change isn't the text it was made for.
 */
import * as Y from "yjs";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  COMPARISON_TABLE_NODE,
  editActions,
  FOOTNOTE_NODE,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_REVISIONS_FIELD,
  MIND_SETTINGS_FIELD,
  NOTE_BLOCK_TYPES,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
  type ProposalRequest,
  type RecordAiUseInput,
  type TouchedParagraphs,
} from "../core/api";
import { originOf, restoreOrigins } from "./blockOrigins";
import { keyedMarkOf, markValueOf } from "./markKeys";
import { markMindCheckUncheckedBlocks, readMindCheck } from "./mindCheck";
import { decidedWithinBlocks, followsOf, staleWithinBlocks } from "./proposalChanges";
import { setTextOrigin } from "./textOrigins";

export { followsOf };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The Proposal a mark's attributes name, or null for anything malformed. */
export function readProposalRef(value: unknown): ProposalRef | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, request, target } = value as Record<string, unknown>;
  if (!isText(id) || !isText(request)) return null;
  return isText(target) ? { id, request, target } : { id, request };
}

/**
 * The hash a Proposal records of the text it changes (`ProposalRef.target`):
 * cyrb53, 53 bits in base 36. Not for secrecy, only to tell whether the text
 * is still the same; the same in the core and the editor.
 */
export function targetHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** How a Proposal's text reads an inline node, whatever it holds (a footnote, its text). */
export const NODE_CHARACTER = "\uFFFC";

/** The inline nodes that read as `NODE_CHARACTER` in a Proposal's text. */
export const INLINE_NODES: ReadonlySet<string> = new Set([
  CITATION_NODE,
  FOOTNOTE_NODE,
  "inlineMath",
  "hardBreak",
  "image",
]);

/** What of a table one Proposal may add or take out apart: a row, or a column's cell in each row. */
export const TABLE_PARTS: ReadonlySet<string> = new Set(["tableRow", "tableHeader", "tableCell"]);

/** How `targetTextIn` reads a node of one kind of document: the Note's or the editor's. */
export interface TargetReading<N> {
  /** A text's characters, anything else in it as `NODE_CHARACTER`; null for any other node. */
  text(node: N): string | null;
  name(node: N): string;
  children(node: N): readonly N[];
}

/**
 * A node's text as a Proposal's target reads it: its characters, an inline
 * node as `NODE_CHARACTER`, a Block as the text of everything in it, run
 * together. A calculated figure reads as an inline node too, or, with
 * `figures` false, as nothing, as targets recorded before figures counted
 * read it (`holdsTarget`). The core reads the Note's nodes with it
 * (`targetText`) and the editor its own (`proposalsIn`), so the two never
 * read a change's text apart (#3958).
 */
export function targetTextIn<N>(node: N, reading: TargetReading<N>, figures = true): string {
  const text = reading.text(node);
  if (text !== null) return text;
  const name = reading.name(node);
  if (INLINE_NODES.has(name)) return NODE_CHARACTER;
  if (name === CALCULATED_FIGURE_NODE) return figures ? NODE_CHARACTER : "";
  return reading
    .children(node)
    .map((child) => targetTextIn(child, reading, figures))
    .join("");
}

type NoteNode = Y.XmlElement | Y.XmlText;

const NOTE_READING: TargetReading<NoteNode> = {
  text: (node) =>
    node instanceof Y.XmlText
      ? (node.toDelta() as Run[])
          .map((run) => (typeof run.insert === "string" ? run.insert : NODE_CHARACTER))
          .join("")
      : null,
  name: (node) => (node instanceof Y.XmlElement ? node.nodeName : ""),
  children: (node) =>
    node instanceof Y.XmlElement
      ? node
          .toArray()
          .filter(
            (child): child is NoteNode =>
              child instanceof Y.XmlText || child instanceof Y.XmlElement,
          )
      : [],
};

/** `targetTextIn` of a node of the Note. */
export const targetText = (node: NoteNode, figures = true): string =>
  targetTextIn(node, NOTE_READING, figures);

/** Begins what a target hashes since calculated figures count in it, to tell it from one recorded before. */
const FIGURES_COUNT = "\u0002";

/** The target a Proposal records of the text it changes, as `targetText` reads it. */
export function recordedTarget(text: string): string {
  return targetHash(`${FIGURES_COUNT}${text}`);
}

/**
 * Whether a recorded target is of the text a Proposal changes now: `text` as `targetText` reads
 * it, or, for a target recorded before calculated figures counted, `before`, read without them,
 * so a figure the User puts in what a removal takes out puts it out of date (#3958) and no
 * Proposal made before is put out of date by that alone.
 */
export function holdsTarget(target: string, text: string, before: string): boolean {
  return target === recordedTarget(text) || target === targetHash(before);
}

/**
 * The Proposals out of date, by id: each records the text it changes
 * (`ProposalRef.target`), and that text isn't there as it was any more. Its
 * removed words (or the Block it removes) must still be what they were, in
 * one piece: words typed between them, or a paragraph split among them, put
 * it out of date as much as an edit to them does. Words typed into what it
 * adds don't: the User may finish a change before accepting it. A table's
 * rows and cells it takes out need only be what they were: a column's cells
 * are one in each row (#3958); a cell the User filled where an Accept would
 * take out a column's cells puts that change out of date (`cellsInColumnsOf`).
 * One drawn from a change out of date (`ProposalAttribute.follows`) is out
 * of date with it, as it can't be accepted without it (#3958); inside one Block, all
 * linked that way are out of date together (#4392).
 * A Proposal that records no text (made before version 5) is never out of date.
 */
export function outOfDateProposals(blocks: Y.XmlFragment): Set<string> {
  const { found, tables } = foundTargets(blocks);
  const stale = new Set<string>();
  for (const [id, entry] of found) if (!upToDate(entry)) stale.add(id);
  for (const table of tables) {
    for (const id of cellsInColumnsOf(gridOf(table)).outOfDate) {
      if (found.get(id)?.target !== undefined) stale.add(id);
    }
  }
  for (const [id, entry] of found) if (entry.follows.some((each) => stale.has(each))) stale.add(id);
  staleWithinBlocks(blocks, stale, (value) => readProposalAttribute(value)?.id ?? null);
  return stale;
}

/** A Proposal as `outOfDateProposals` finds it: what it records, and what it changes now. */
interface FoundTarget {
  request: string;
  target: string | undefined;
  /** What it removes now (`targetText`), and the same read as targets were before figures counted. */
  text: string;
  before: string;
  /** Where each removed part is: parts in one piece are numbered in a row. */
  at: number[];
  /** Whether each of its parts met is a table's row or cell. */
  table: boolean;
  /** The Proposals it was made from (`ProposalAttribute.follows`). */
  follows: string[];
}

const upToDate = (entry: FoundTarget) => {
  if (entry.target === undefined) return true;
  const apart = entry.at.some((at, index) => index > 0 && at !== (entry.at[index - 1] ?? 0) + 1);
  return !apart && holdsTarget(entry.target, entry.text, entry.before);
};

/** Each Proposal in the Note as `outOfDateProposals` finds it, by id, with the tables met. */
function foundTargets(blocks: Y.XmlFragment): {
  found: Map<string, FoundTarget>;
  tables: Y.XmlElement[];
} {
  const found = new Map<string, FoundTarget>();
  /** Each run of text, Block boundary and node counts one: parts in one piece are numbered in a row. */
  let atom = 0;
  const tables: Y.XmlElement[] = [];
  const note = (
    ref: ProposalRef,
    removes: { text: string; before: string } | null,
    part: Y.XmlElement | null,
  ) => {
    let entry = found.get(ref.id);
    if (!entry) {
      entry = {
        request: ref.request,
        target: ref.target,
        text: "",
        before: "",
        at: [],
        table: true,
        follows: [],
      };
      found.set(ref.id, entry);
    }
    entry.target ??= ref.target;
    if (part) entry.follows.push(...followsOf(part.getAttribute(PROPOSAL_ATTRIBUTE)));
    const placed = part === null || !TABLE_PARTS.has(part.nodeName);
    if (placed) entry.table = false;
    if (removes !== null) {
      entry.text += removes.text;
      entry.before += removes.before;
      if (placed) entry.at.push(atom);
    }
  };
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as Run[]) {
          const removed = readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
          const added = readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
          const text = typeof run.insert === "string" ? run.insert : NODE_CHARACTER;
          if (removed) note(removed, { text, before: text }, null);
          if (added) note(added, null, null);
          atom++;
        }
      } else if (child instanceof Y.XmlElement) {
        const attribute = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (attribute) {
          note(
            attribute,
            attribute.kind === "delete"
              ? { text: targetText(child), before: targetText(child, false) }
              : null,
            child,
          );
          atom++;
          continue;
        }
        if (child.nodeName === "table") tables.push(child);
        atom++;
        visit(child);
        atom++;
      }
    }
  };
  visit(blocks);
  return { found, tables };
}

/**
 * Does `change`, then records again the text each change to a table's rows or cells takes out
 * (`ProposalRef.target`) that was up to date before and no longer is: a part of it that went into
 * another change's row reads as gone, and one that came out of it as back, which no edit of the
 * User's did (#3958). So deciding one change, or a later change of the same run, never leaves
 * another the User can't decide. `which` limits it to the changes it picks.
 */
export function keepingTablesDecidable<T>(
  blocks: Y.XmlFragment,
  change: () => T,
  which: (proposal: ProposalRef) => boolean = () => true,
): T {
  const before = new Set<string>();
  for (const [id, entry] of foundTargets(blocks).found) {
    if (entry.table && upToDate(entry) && which({ id, request: entry.request })) {
      before.add(id);
    }
  }
  const result = change();
  if (before.size === 0) return result;
  const again = new Map<string, string>();
  for (const [id, entry] of foundTargets(blocks).found) {
    if (before.has(id) && entry.table && !upToDate(entry))
      again.set(id, recordedTarget(entry.text));
  }
  if (again.size === 0) return result;
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const value: unknown = child.getAttribute(PROPOSAL_ATTRIBUTE);
      const target = again.get(readProposalAttribute(value)?.id ?? "");
      if (target !== undefined && typeof value === "object" && value !== null) {
        (child as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
          PROPOSAL_ATTRIBUTE,
          { ...value, target },
        );
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
  return result;
}

/**
 * A table as its changes' decisions meet it: each row's own change, and each cell's, whether it
 * holds anything, and how many columns it spans (a merged cell more than one).
 */
export type TableGrid = readonly {
  ref: ProposalAttribute | null;
  cells: readonly { ref: ProposalAttribute | null; filled: boolean; span: number }[];
}[];

/** A cell of a row the User added or pasted, in the place of a column a change takes out or puts in. */
export interface ColumnPlace {
  ref: ProposalAttribute;
  row: number;
  cell: number;
  /** What takes it out with the column's own cells: an Accept of a column taken out, a Reject of one put in. */
  on: "accept" | "reject";
  filled: boolean;
  /**
   * For a merged cell, which of its columns is the place: the decision narrows it by that one,
   * as deleting a column in the editor does, and it stays with its words. Null for a cell of its own.
   */
  within: number | null;
}

/**
 * The cells of rows the User added or pasted while a column's change waited that lie in the
 * place of that column's cells in the rows the change was made for, counted in columns, a merged
 * cell as the columns it spans. The decision that takes the column's cells out takes these out
 * too, or narrows a merged cell there, or the row is left a column wider with its values under
 * other headings (#3958). One the User filled makes the change out of date when an Accept would
 * take it out; one a Reject would take out is drawn with the column it goes with. Rows of another
 * width than the change's are left as they are.
 */
export function cellsInColumnsOf(grid: TableGrid): {
  places: ColumnPlace[];
  outOfDate: Set<string>;
} {
  const widthOf = (row: TableGrid[number]) =>
    row.cells.reduce((width, cell) => width + cell.span, 0);
  const columns = new Map<
    string,
    { ref: ProposalAttribute; width: number; at: Map<number, "accept" | "reject"> }
  >();
  for (const row of grid) {
    if (row.ref) continue;
    const width = widthOf(row);
    let column = 0;
    for (const cell of row.cells) {
      const at = column;
      column += cell.span;
      if (!cell.ref) continue;
      const known = columns.get(cell.ref.id) ?? {
        ref: cell.ref,
        width,
        at: new Map<number, "accept" | "reject">(),
      };
      if (known.width === width) known.at.set(at, cell.ref.kind === "delete" ? "accept" : "reject");
      columns.set(cell.ref.id, known);
    }
  }
  const places: ColumnPlace[] = [];
  const outOfDate = new Set<string>();
  for (const [rowAt, row] of grid.entries()) {
    // A row another change takes out is still the User's till that change is decided.
    if (row.ref?.kind === "insert") continue;
    const marked = new Set(row.cells.flatMap((cell) => cell.ref?.id ?? []));
    const starts: number[] = [];
    let column = 0;
    for (const cell of row.cells) {
      starts.push(column);
      column += cell.span;
    }
    for (const [id, { ref, width, at }] of columns) {
      if (marked.has(id) || width !== column || row.ref?.id === id) continue;
      for (const [place, on] of at) {
        const cellAt = starts.findLastIndex((start) => start <= place);
        const cell = row.cells[cellAt];
        if (!cell) continue;
        const within = cell.span > 1 ? place - (starts[cellAt] ?? 0) : null;
        places.push({ ref, row: rowAt, cell: cellAt, on, filled: cell.filled, within });
        if (on === "accept" && cell.filled && within === null) outOfDate.add(id);
      }
    }
  }
  return { places, outOfDate };
}

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

/** How many columns a cell with this `colspan` spans. */
export const spanOf = (colspan: unknown): number =>
  typeof colspan === "number" && Number.isInteger(colspan) && colspan > 1 ? colspan : 1;

/** A table's rows and cells as its changes' decisions meet them (`TableGrid`). */
export function gridOf(table: Y.XmlElement): TableGrid {
  const refOf = (element: Y.XmlElement) =>
    readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  return elementsOf(table).map((row) => ({
    ref: refOf(row),
    cells: elementsOf(row).map((cell) => ({
      ref: refOf(cell),
      filled: holdsContent(cell),
      span: spanOf(cell.getAttribute("colspan")),
    })),
  }));
}

/**
 * Whether a Block holds anything the User put there: words, or an inline node, such as a
 * calculated figure, of which a Proposal's target reads no text (#3958). Empty paragraphs hold
 * nothing. The editor reads its own nodes the same way (`holdsContentOf`).
 */
export function holdsContent(element: Y.XmlElement): boolean {
  return element
    .toArray()
    .some((child) =>
      child instanceof Y.XmlText
        ? child.length > 0
        : child instanceof Y.XmlElement &&
          (TEXT_BLOCKS.has(element.nodeName) || holdsContent(child)),
    );
}

/** A node's `proposal` attribute, or null for none or anything malformed. */
export function readProposalAttribute(value: unknown): ProposalAttribute | null {
  const ref = readProposalRef(value);
  const kind = ref && (value as Record<string, unknown>).kind;
  return ref && (kind === "insert" || kind === "delete") ? { ...ref, kind } : null;
}

/** What resolving a Proposal did, for the record of AI use (#292). */
export interface ResolvedProposal extends ProposalRef {
  /** How much text it added that stays (an inline node counts as one): none once rejected. */
  characters: number;
  /** The Blocks (by their ids) holding what it added that stays: none once rejected. */
  blockIds: string[];
}

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** The length of a node's text, an inline node counting as one. */
function textLength(node: Y.XmlElement | Y.XmlText): number {
  if (node instanceof Y.XmlText) return node.length;
  const children = node.toArray();
  if (children.length === 0) return 1;
  let length = 0;
  for (const child of children) {
    if (child instanceof Y.XmlText || child instanceof Y.XmlElement) length += textLength(child);
  }
  return length;
}

const idOf = (element: Y.XmlElement): string | null => {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && id !== "" ? id : null;
};

/**
 * What a decision of `picked` decides: with each Proposal that follows others
 * (`ProposalAttribute.follows`), them, and with them, it, so a chart drawn again from a table's
 * change never stands without that change, nor stays drawn from one rejected (#3958), and a
 * Citation a rewrite takes out never goes without the rewrite (#4392). Inside one Block, those
 * linked that way are one change: deciding any of them decides them all (#4392).
 */
function decidedWith(
  blocks: Y.XmlFragment,
  picked: (proposal: ProposalRef) => boolean,
  outcome: "accept" | "reject",
): (proposal: ProposalRef) => boolean {
  const follows = new Map<string, string[]>();
  for (const child of blocks.createTreeWalker((type) => type instanceof Y.XmlElement)) {
    if (!(child instanceof Y.XmlElement)) continue;
    const value = child.getAttribute(PROPOSAL_ATTRIBUTE);
    const ref = readProposalAttribute(value);
    const followed = followsOf(value);
    if (ref && followed.length > 0) follows.set(ref.id, followed);
  }
  if (follows.size === 0) return picked;
  const stale = outcome === "accept" ? outOfDateProposals(blocks) : new Set<string>();
  const waiting = pendingProposals(blocks);
  const open = new Set(waiting.map((ref) => ref.id));
  const chosen = new Set(
    waiting.filter((ref) => picked(ref) && !stale.has(ref.id)).map((ref) => ref.id),
  );
  const refIdOf = (value: unknown) => readProposalAttribute(value)?.id ?? null;
  decidedWithinBlocks(blocks, chosen, (id) => open.has(id) && !stale.has(id), refIdOf);
  const leftOf = (followed: readonly string[]) => followed.filter((id) => open.has(id));
  for (const [id, followed] of follows) {
    if (!chosen.has(id)) continue;
    const left = leftOf(followed);
    // Accepted, it would draw what one of them, out of date, can no longer put in.
    if (left.some((each) => stale.has(each))) chosen.delete(id);
    else for (const each of left) chosen.add(each);
  }
  for (const [id, followed] of follows) {
    const left = leftOf(followed);
    if (chosen.has(id) || left.length === 0) continue;
    const decides =
      outcome === "reject"
        ? left.some((each) => chosen.has(each))
        : left.every((each) => chosen.has(each));
    if (decides) chosen.add(id);
  }
  return (proposal) => chosen.has(proposal.id);
}

/**
 * Accepts or rejects the Proposals `wanted` picks, everywhere in the Mind's
 * Blocks, in the caller's Yjs transaction, with those decided with them
 * (`ProposalAttribute.follows`). Returns what each one did, in the order they
 * come in the Mind. One out of date is left as it is when accepting.
 */
export function resolveProposals(
  blocks: Y.XmlFragment,
  picked: (proposal: ProposalRef) => boolean,
  outcome: "accept" | "reject",
  within?: ReadonlySet<string>,
): ResolvedProposal[] {
  return keepingTablesDecidable(blocks, () =>
    resolveExactly(blocks, decidedWith(blocks, picked, outcome), outcome, within),
  );
}

/** `resolveProposals` of what `picked` picks alone. */
function resolveExactly(
  blocks: Y.XmlFragment,
  picked: (proposal: ProposalRef) => boolean,
  outcome: "accept" | "reject",
  within?: ReadonlySet<string>,
): ResolvedProposal[] {
  const stale = outcome === "accept" ? outOfDateProposals(blocks) : new Set<string>();
  const wanted = (proposal: ProposalRef) => picked(proposal) && !stale.has(proposal.id);
  const resolved = new Map<string, ResolvedProposal>();
  const order: string[] = [];
  /** Where each request's first top-level Block removed by a reject was: what it revised goes back there. */
  const removedAt = new Map<string, number>();
  const removedFrom = new Map<string, string | null>();
  const rejectedIn = new Map<string, Set<string>>();
  const rejected = (request: string, top: string | null) => {
    if (outcome !== "reject" || !top) return;
    const tops = rejectedIn.get(request) ?? new Set<string>();
    tops.add(top);
    rejectedIn.set(request, tops);
  };
  const note = (ref: ProposalRef, characters: number, blockId: string | null) => {
    let entry = resolved.get(ref.id);
    if (!entry) {
      entry = { id: ref.id, request: ref.request, characters: 0, blockIds: [] };
      resolved.set(ref.id, entry);
      order.push(ref.id);
    }
    entry.characters += characters;
    if (characters > 0 && blockId && !entry.blockIds.includes(blockId))
      entry.blockIds.push(blockId);
  };

  /** Where a decision took text or an inline node out: texts it leaves side by side are joined. */
  const narrowed = new Set<Y.XmlElement>();
  /** List items a decision took a Block out of, which may no longer start with their own paragraph. */
  const items = new Set<Y.XmlElement>();
  const resolveText = (text: Y.XmlText, owner: string | null, top: string | null) => {
    const edits: { at: number; length: number; cleared: Record<string, null>; gone: boolean }[] =
      [];
    let at = 0;
    for (const run of text.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const edit = { at, length, cleared: {} as Record<string, null>, gone: false };
      for (const [key, value] of Object.entries(run.attributes ?? {})) {
        const mark = keyedMarkOf(key);
        if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) continue;
        const ref = readProposalRef(value);
        if (!ref || !wanted(ref)) continue;
        const keep = (mark === PROPOSAL_INSERT_MARK) === (outcome === "accept");
        if (keep) edit.cleared[key] = null;
        else edit.gone = true;
        note(ref, keep && mark === PROPOSAL_INSERT_MARK ? length : 0, owner);
        rejected(ref.request, top);
      }
      if (edit.gone || Object.keys(edit.cleared).length > 0) edits.push(edit);
      at += length;
    }
    if (edits.some((edit) => edit.gone) && text.parent instanceof Y.XmlElement) {
      narrowed.add(text.parent);
    }
    // From the end, so each edit's place is still where it was read.
    for (const edit of edits.reverse()) {
      if (edit.gone) text.delete(edit.at, edit.length);
      else text.format(edit.at, edit.length, edit.cleared);
    }
  };

  const visit = (
    parent: Y.XmlFragment | Y.XmlElement,
    owner: string | null,
    above: string | null,
  ) => {
    const children = parent.toArray();
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child instanceof Y.XmlText) {
        resolveText(child, owner, above);
        continue;
      }
      if (!(child instanceof Y.XmlElement)) continue;
      const top = parent === blocks ? idOf(child) : above;
      if (parent === blocks && within && (!top || !within.has(top))) continue;
      // A footnote has an id but isn't a Block, and one a Proposal moves holds the User's text.
      const footnote = child.nodeName === FOOTNOTE_NODE;
      const own = (footnote ? null : idOf(child)) ?? owner;
      const attribute = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (attribute && wanted(attribute)) {
        const keep = (attribute.kind === "insert") === (outcome === "accept");
        const written = keep && attribute.kind === "insert" && !footnote;
        note(attribute, written ? textLength(child) : 0, own);
        rejected(attribute.request, top);
        if (!keep) {
          if (parent === blocks) {
            removedAt.set(attribute.request, index);
            removedFrom.set(attribute.request, answerOf(child));
          }
          parent.delete(index, 1);
          if (parent instanceof Y.XmlElement) narrowed.add(parent);
          if (parent instanceof Y.XmlElement && LIST_ITEMS.has(parent.nodeName)) items.add(parent);
          continue;
        }
        child.removeAttribute(PROPOSAL_ATTRIBUTE);
      }
      if (child.nodeName === "table") refitRows(child, wanted, outcome);
      visit(child, own, top);
    }
  };

  visit(blocks, null, null);
  const depth = (element: Y.XmlElement) => {
    let count = 0;
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) count++;
    return count;
  };
  for (const item of [...items].sort((a, b) => depth(b) - depth(a))) liftNested(item);
  for (const element of narrowed) joinTexts(element);
  const restored = settleRevisions(
    blocks,
    new Set([...resolved.values()].map((each) => each.request)),
    outcome,
    removedAt,
  );
  // What a rejected revision brings back that the same Answer wrote goes too, so an Answer that
  // revised the text it had just written is taken back whole, while an earlier Answer's text
  // comes back waiting. It never waited for the User, so it isn't in what this returns.
  const sameAnswer = new Set<string>();
  for (const [request, kept] of restored) {
    const answer = removedFrom.get(request);
    for (const { element, from } of kept) {
      const ref = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
      if (ref && answer && from === answer) sameAnswer.add(ref.id);
    }
  }
  if (sameAnswer.size > 0) resolveProposals(blocks, (ref) => sameAnswer.has(ref.id), "reject");
  if (blocks.doc) {
    // A change written over Blocks gave them its origin (`setOriginsOf`): taken out, it gives theirs back.
    for (const [request, tops] of rejectedIn) {
      const done = [...tops].filter((top) => !waitsIn(blocks, top, request));
      restoreOrigins(blocks.doc, request, done);
    }
  }
  // Walked from the end: the first one met is the last in the Mind.
  return order.reverse().map((id) => resolved.get(id) as ResolvedProposal);
}

const LIST_ITEMS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);
const LISTS: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

/**
 * A list item whose own paragraph was taken out, its nested lists' items put in its place, at its
 * depth and in order. The editor drops an item that doesn't start with a paragraph, and every item
 * nested in it with it, though only the paragraph was asked to go (#4033). Nested items of another
 * kind than it can't stand in its list: the item keeps them, under an empty paragraph.
 */
function liftNested(item: Y.XmlElement): void {
  const list = item.parent;
  if (removedFromNote(item) || !(list instanceof Y.XmlElement)) return;
  const leads = (node: unknown) => node instanceof Y.XmlElement && node.nodeName === "paragraph";
  if (leads(item.get(0))) return;
  const lifted: Y.XmlElement[] = [];
  let lists = 0;
  for (const child of item.toArray()) {
    if (!(child instanceof Y.XmlElement) || !LISTS.has(child.nodeName)) break;
    const nested = elementsOf(child);
    if (nested.some((each) => each.nodeName !== item.nodeName)) break;
    lifted.push(...nested.map((each) => each.clone()));
    lists++;
  }
  const at = list.toArray().indexOf(item);
  if (lists > 0) item.delete(0, lists);
  if (item.length === 0) list.delete(at, 1);
  else if (!leads(item.get(0))) item.insert(0, [new Y.XmlElement("paragraph")]);
  if (lifted.length > 0) list.insert(at, lifted);
}

/**
 * Whether a part of a Note was taken out of it, or is in a part that was. Yjs keeps a deleted
 * part's parent and has no public way to ask this: its own record, `Item.deleted`, is reached
 * through `_item` (tests/shared/removedFromNote.test.ts fails if a Yjs upgrade changes that).
 */
export function removedFromNote(part: Y.XmlElement | Y.XmlText): boolean {
  for (let at: unknown = part; at instanceof Y.AbstractType; at = at.parent) {
    if (at._item?.deleted) return true;
  }
  return false;
}

/**
 * Joins the texts side by side in `element` into one, as the editor keeps a paragraph's text. Its
 * Yjs binding joins two as it draws them but drops the words of a third (the fix for
 * y-prosemirror issue 160), so a paragraph an Undo brought back with three would come back
 * without them (#3958).
 */
function joinTexts(element: Y.XmlElement): void {
  if (removedFromNote(element)) return;
  const children = element.toArray();
  for (let index = children.length - 1; index > 0; index--) {
    const before = children[index - 1];
    const text = children[index];
    if (!(before instanceof Y.XmlText) || !(text instanceof Y.XmlText)) continue;
    before.applyDelta([{ retain: before.length }, ...text.toDelta()]);
    element.delete(index, 1);
  }
}

/**
 * Before a table's changes are decided: takes out of each row the User added or pasted the cells
 * the decision takes out with a column's own, or narrows a merged cell there (`cellsInColumnsOf`),
 * so every row keeps as many columns as the others and each value stays under its heading (#3958).
 */
function refitRows(
  table: Y.XmlElement,
  wanted: (ref: ProposalRef) => boolean,
  outcome: "accept" | "reject",
): void {
  const rows = elementsOf(table);
  const out = new Map<number, Map<number, (number | null)[]>>();
  for (const place of cellsInColumnsOf(gridOf(table)).places) {
    if (place.on !== outcome || !wanted(place.ref)) continue;
    const row = out.get(place.row) ?? new Map<number, (number | null)[]>();
    row.set(place.cell, [...(row.get(place.cell) ?? []), place.within]);
    out.set(place.row, row);
  }
  for (const [at, places] of out) {
    const row = rows[at];
    if (!row) continue;
    const cells = elementsOf(row);
    for (const [place, within] of [...places].sort(([a], [b]) => b - a)) {
      const cell = cells[place];
      if (!cell) continue;
      const span = spanOf(cell.getAttribute("colspan")) - within.length;
      if (within.includes(null) || span < 1) {
        row.delete(row.toArray().indexOf(cell), 1);
        continue;
      }
      const widths: unknown = cell.getAttribute("colwidth");
      const kept = Array.isArray(widths)
        ? widths.flatMap((width: unknown, column) =>
            typeof width === "number" && !within.includes(column) ? [width] : [],
          )
        : null;
      const attributes = cell as unknown as Y.XmlElement<Record<string, number | number[] | null>>;
      attributes.setAttribute("colspan", span);
      attributes.setAttribute("colwidth", kept?.some((width) => width > 0) ? kept : null);
    }
  }
}

function waitsIn(blocks: Y.XmlFragment, blockId: string, request: string): boolean {
  const block = blocks
    .toArray()
    .find((each): each is Y.XmlElement => each instanceof Y.XmlElement && idOf(each) === blockId);
  if (!block) return false;
  const own = readProposalAttribute(block.getAttribute(PROPOSAL_ATTRIBUTE));
  return (
    own?.request === request || pendingProposals(block).some((each) => each.request === request)
  );
}

function answerOf(element: Y.XmlElement): string | null {
  const id = idOf(element);
  const from = element.doc && id ? originOf(element.doc, id)?.from : null;
  return from ? JSON.stringify(from) : null;
}

const REVISED_BLOCKS = "blocks";
const REVISED_AFTER = "after";
const REVISED_FROM = "from";

const revisionsOf = (blocks: Y.XmlFragment) =>
  blocks.doc?.getMap<Y.Map<unknown>>(MIND_REVISIONS_FIELD) ?? null;

/**
 * Keeps the top-level Blocks a revision by `request` replaces, before they go,
 * and the Block before them, so rejecting the revision brings them back
 * (`MIND_REVISIONS_FIELD`).
 */
export function keepRevised(
  blocks: Y.XmlFragment,
  request: string,
  replaced: readonly Y.XmlElement[],
): void {
  const revisions = revisionsOf(blocks);
  const first = replaced[0];
  if (!revisions || !first) return;
  const before = blocks.get(blocks.toArray().indexOf(first) - 1);
  const kept = new Y.Array<Y.XmlElement>();
  kept.insert(
    0,
    replaced.map((element) => element.clone()),
  );
  const revision = new Y.Map<unknown>();
  revision.set(REVISED_BLOCKS, kept);
  revision.set(REVISED_AFTER, before instanceof Y.XmlElement ? idOf(before) : null);
  // Read now: a revision that rewrites Blocks in place keeps their ids, which then take its origin.
  revision.set(REVISED_FROM, replaced.map(answerOf));
  revisions.set(request, revision);
}

/** The ids of the top-level Blocks a revision by `request` keeps for rejecting it to put back (`keepRevised`). */
export function revisedBlockIds(blocks: Y.XmlFragment, request: string): Set<string> {
  const kept = revisionsOf(blocks)?.get(request)?.get(REVISED_BLOCKS);
  if (!(kept instanceof Y.Array)) return new Set();
  return new Set(
    kept.toArray().flatMap((each) => (each instanceof Y.XmlElement ? (idOf(each) ?? []) : [])),
  );
}

/**
 * Puts back what a revision by `request` replaced, after the Block that was
 * before it, unless a change of it still waits or they are back already: a
 * reject undone and done again puts them back once. Forgets the revision then,
 * so nothing can put the Blocks back after the User turns them down. Returns
 * what it put back, each with the Answer it came from when it was replaced.
 */
export function restoreRevised(
  blocks: Y.XmlFragment,
  request: string,
  fallback?: number,
): { element: Y.XmlElement; from: string | null }[] {
  const revision = revisionsOf(blocks)?.get(request);
  const kept = revision?.get(REVISED_BLOCKS);
  if (!revision || !(kept instanceof Y.Array)) return [];
  if (pendingProposals(blocks).some((each) => each.request === request)) return [];
  const elements = kept
    .toArray()
    .filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const children = blocks.toArray();
  const ids = new Set(
    children.flatMap((child) => (child instanceof Y.XmlElement ? (idOf(child) ?? []) : [])),
  );
  if (elements.some((element) => ids.has(idOf(element) ?? ""))) return [];
  const after = revision.get(REVISED_AFTER);
  const anchor =
    typeof after === "string"
      ? children.findIndex((child) => child instanceof Y.XmlElement && idOf(child) === after)
      : -1;
  const at =
    after === null
      ? 0
      : anchor >= 0
        ? anchor + 1
        : Math.min(fallback ?? blocks.length, blocks.length);
  const copies = elements.map((element) => element.clone());
  blocks.insert(at, copies);
  const from = revision.get(REVISED_FROM);
  revisionsOf(blocks)?.delete(request);
  return copies.map((element, index) => {
    const answer = Array.isArray(from) ? from[index] : null;
    return { element, from: typeof answer === "string" ? answer : null };
  });
}

/**
 * What revisions of the resolved requests replaced: back once all their new Blocks are rejected,
 * gone once any is accepted. Returns what came back, by the request whose revision it was.
 */
function settleRevisions(
  blocks: Y.XmlFragment,
  requests: ReadonlySet<string>,
  outcome: "accept" | "reject",
  removedAt: ReadonlyMap<string, number>,
): Map<string, ReturnType<typeof restoreRevised>> {
  const restored = new Map<string, ReturnType<typeof restoreRevised>>();
  const revisions = revisionsOf(blocks);
  if (!revisions || revisions.size === 0) return restored;
  for (const request of requests) {
    if (!revisions.has(request)) continue;
    if (outcome === "accept") revisions.delete(request);
    else restored.set(request, restoreRevised(blocks, request, removedAt.get(request)));
  }
  return restored;
}

/** The Proposals waiting in the Mind's Blocks, each once, in the order they start. */
export function pendingProposals(blocks: Y.XmlFragment | Y.XmlElement): ProposalRef[] {
  const found = new Map<string, ProposalRef>();
  for (const ref of proposalParts(blocks)) if (!found.has(ref.id)) found.set(ref.id, ref);
  return [...found.values()];
}

/**
 * Each part of the Proposals waiting in the Mind's Blocks, in the order they come: a Block's
 * attribute or a run of marked text, so a change with parts in two cells is there twice.
 */
export function proposalParts(blocks: Y.XmlFragment | Y.XmlElement): ProposalRef[] {
  const parts: ProposalRef[] = [];
  const add = (ref: ProposalRef | null) => {
    if (ref) parts.push(ref);
  };
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as Run[]) {
          add(readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes)));
          add(readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)));
        }
      } else if (child instanceof Y.XmlElement) {
        add(readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE)));
        visit(child);
      }
    }
  };
  visit(blocks);
  return parts;
}

/**
 * How many changes wait, or wait of those `belongs` takes: the Proposals Accept all and Reject
 * all act on, which the Mind's bar, the assistant's lines and its change card all count.
 */
export function waitingChanges(
  blocks: Y.XmlFragment,
  belongs: (ref: ProposalRef) => boolean = () => true,
): number {
  return pendingProposals(blocks).filter(belongs).length;
}

/**
 * What an applied row still says waits: the changes a Mind counts as waiting, less the ones its
 * apply took, and whether the Mind's copy has the apply yet — it counts the taken ones as waiting
 * until the update that applied them arrives (#1325, #1358).
 */
export function appliedWaiting(
  pending: readonly string[],
  accepted: readonly string[] | undefined,
): { count: number; settled: boolean } {
  if (!accepted) return { count: pending.length, settled: true };
  const taken = new Set(accepted);
  return {
    count: pending.filter((id) => !taken.has(id)).length,
    settled: !pending.some((id) => taken.has(id)),
  };
}

export const TEXT_BLOCKS: ReadonlySet<string> = new Set(["paragraph", "heading"]);

/** A paragraph or heading with nothing in it: an empty line, which no count takes for a paragraph. */
export const isEmptyLine = (element: Y.XmlElement): boolean =>
  TEXT_BLOCKS.has(element.nodeName) &&
  element.toArray().every((child) => child instanceof Y.XmlText && child.length === 0);

/**
 * What a paragraph or heading came to in a change: its words changed where they stand; the whole
 * Block added or removed (a heading that way is a section's title, not a paragraph written, as
 * "Wrote 3 paragraphs" counts it); or not touched.
 */
export type ChangeKind =
  | "edited"
  | "added"
  | "removed"
  | "title-added"
  | "title-removed"
  | "table-added"
  | "table-removed"
  | "kept";

/**
 * How many paragraphs changed, each counted once (#1335), from what happened to each paragraph in
 * the order they stand. A paragraph with words changed is one. Paragraphs added or removed whole
 * and side by side are one for each that pairs: a paragraph written anew is the old one removed and
 * the new one added, so of the two sides the larger counts. Titles count only where a stretch holds
 * nothing else.
 */
export function countChanged(kinds: Iterable<ChangeKind>): number {
  let count = 0;
  const run = { added: 0, removed: 0, "title-added": 0, "title-removed": 0 };
  const close = () => {
    const paragraphs = Math.max(run.added, run.removed);
    count += paragraphs > 0 ? paragraphs : Math.max(run["title-added"], run["title-removed"]);
    run.added = run.removed = run["title-added"] = run["title-removed"] = 0;
  };
  for (const kind of kinds) {
    // A table added or removed whole counts as a table, not as paragraphs.
    if (kind === "table-added" || kind === "table-removed") continue;
    if (kind === "edited" || kind === "kept") {
      close();
      if (kind === "edited") count++;
    } else run[kind]++;
  }
  close();
  return count;
}

/** How many paragraphs and headings of a change were edited, added, taken out or left as they were: counts, never text. */
export function touchedBy(kinds: Iterable<ChangeKind>): TouchedParagraphs {
  const touched: TouchedParagraphs = {
    edited: 0,
    added: 0,
    removed: 0,
    titlesAdded: 0,
    titlesRemoved: 0,
    untouched: 0,
  };
  for (const kind of kinds) {
    if (kind === "edited") touched.edited++;
    else if (kind === "added") touched.added++;
    else if (kind === "removed") touched.removed++;
    else if (kind === "title-added") touched.titlesAdded++;
    else if (kind === "title-removed") touched.titlesRemoved++;
    else if (kind === "kept") touched.untouched++;
  }
  return touched;
}

/**
 * Every paragraph and table a change came to it added whole, the User's kept as they were: it
 * added them and changed none, as everything said of it must say (#2356).
 */
export function addsOnly(kinds: Iterable<ChangeKind>): boolean {
  let added = false;
  for (const kind of kinds) {
    if (kind === "added" || kind === "title-added" || kind === "table-added") added = true;
    else if (kind !== "kept") return false;
  }
  return added;
}

/** Every paragraph the change counts it removes whole: a removal and nothing else (#2356). */
export function onlyRemoves(kinds: Iterable<ChangeKind>): boolean {
  let removed = false;
  for (const kind of kinds) {
    if (kind === "removed") removed = true;
    else if (kind !== "kept") return false;
  }
  return removed;
}

/**
 * How many paragraphs the Proposals that `belongs` takes change (`countChanged`): those whose
 * words they change, and those they add or remove whole, but for the cells of a table they add
 * or remove. What a change's count counts.
 */
export function changedParagraphs(
  blocks: Y.XmlFragment,
  belongs: (ref: ProposalRef) => boolean,
): number {
  return countChanged(changeKinds(blocks, belongs));
}

/** What each paragraph and heading came to in the Proposals that `belongs` takes, in order. */
export function changeKinds(
  blocks: Y.XmlFragment,
  belongs: (ref: ProposalRef) => boolean,
): ChangeKind[] {
  const ours = (ref: ProposalRef | null) => ref !== null && belongs(ref);
  const wordsChanged = (element: Y.XmlElement) =>
    element
      .toArray()
      .some((child) =>
        child instanceof Y.XmlText
          ? (child.toDelta() as Run[]).some(
              (run) =>
                ours(readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes))) ||
                ours(readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes))),
            )
          : child instanceof Y.XmlElement &&
            ours(readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))),
      );
  const kinds: ChangeKind[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement, whole: "added" | "removed" | null) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      const own =
        whole ?? (ours(proposal) ? (proposal?.kind === "insert" ? "added" : "removed") : null);
      // A table added or removed whole counts as a table, not by its cells.
      if (child.nodeName === "table" && own) {
        kinds.push(own === "added" ? "table-added" : "table-removed");
        continue;
      }
      if (TEXT_BLOCKS.has(child.nodeName)) {
        // An empty line taken out, as text written into an empty Note takes its place (#3759).
        if (own === "removed" && isEmptyLine(child)) continue;
        if (own) kinds.push(child.nodeName === "heading" ? `title-${own}` : own);
        else kinds.push(wordsChanged(child) ? "edited" : "kept");
      } else visit(child, own);
    }
  };
  visit(blocks, null);
  return kinds;
}

const requestsOf = (doc: Y.Doc) => doc.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD);

const DECISION_KEYS = { accept: "accepted", reject: "rejected" } as const;

const BLOCK_NODE_NAMES: ReadonlySet<string> = new Set([
  ...NOTE_BLOCK_TYPES,
  ANSWER_BLOCK,
  COMPARISON_TABLE_NODE,
]);

/**
 * The ids of Blocks carrying live `outside-agent` Proposals (inserts or deletes) matching
 * `picked` when the Note already holds a complete `MindCheckRun`, so accepting them can record
 * those Blocks as unchecked (#3862). Returns an empty set when no complete check exists.
 */
export function outsideProposalBlockIds(
  doc: Y.Doc,
  blocks: Y.XmlFragment,
  picked: (proposal: ProposalRef) => boolean,
): Set<string> {
  const existing = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD));
  if (!existing || existing.stop !== null) return new Set();
  const stale = outOfDateProposals(blocks);
  const touched = new Set<string>();
  const isOutside = (ref: ProposalRef) =>
    picked(ref) &&
    !stale.has(ref.id) &&
    proposalRequestOf(doc, ref.request)?.source === "outside-agent";
  const record = (owner: string | null, top: string | null) => {
    const target = owner ?? top;
    if (target) touched.add(target);
  };
  const visit = (
    parent: Y.XmlFragment | Y.XmlElement,
    owner: string | null,
    above: string | null,
  ) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as Run[]) {
          for (const [key, value] of Object.entries(run.attributes ?? {})) {
            const mark = keyedMarkOf(key);
            if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) continue;
            const ref = readProposalRef(value);
            if (ref && isOutside(ref)) record(owner, above);
          }
        }
        continue;
      }
      if (!(child instanceof Y.XmlElement)) continue;
      const top = parent === blocks ? idOf(child) : above;
      // Inline nodes like Citations and calculated figures carry their own ids, not a Block's.
      const own = (BLOCK_NODE_NAMES.has(child.nodeName) ? idOf(child) : null) ?? owner;
      const attribute = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (attribute && isOutside(attribute)) record(own, top);
      visit(child, own, top);
    }
  };
  visit(blocks, null, null);
  return touched;
}

/**
 * `resolveProposals` for what the User decides, which the Mind also remembers
 * per request (how many were accepted and how many rejected), so a later
 * Question knows what became of an Answer's changes. What an outside agent
 * wrote is third-party text once accepted, in the Blocks that hold it (#352);
 * rejected, it leaves no mark. In the caller's transaction, as
 * `resolveProposals` is.
 */
export function decideProposals(
  blocks: Y.XmlFragment,
  picked: (proposal: ProposalRef) => boolean,
  outcome: "accept" | "reject",
): ResolvedProposal[] {
  const { doc } = blocks;
  const wanted = decidedWith(blocks, picked, outcome);
  const touched = outcome === "accept" && doc ? outsideProposalBlockIds(doc, blocks, wanted) : null;
  const resolved = keepingTablesDecidable(blocks, () => resolveExactly(blocks, wanted, outcome));
  if (!doc) return resolved;
  const requests = requestsOf(doc);
  if (outcome === "accept") {
    const agents = resolved
      .filter((each) => proposalRequestOf(doc, each.request)?.source === "outside-agent")
      .flatMap((each) => each.blockIds);
    if (agents.length > 0) setTextOrigin(doc, agents, "outside-agent");
    if (touched && touched.size > 0 && resolved.length > 0) {
      markMindCheckUncheckedBlocks(doc.getMap(MIND_SETTINGS_FIELD), touched);
    }
  }
  const key = DECISION_KEYS[outcome];
  const counts = new Map<string, number>();
  for (const each of resolved) counts.set(each.request, (counts.get(each.request) ?? 0) + 1);
  for (const [request, count] of counts) {
    const made = requests.get(request);
    if (typeof made !== "object" || made === null) continue;
    const before = (made as Record<string, unknown>)[key];
    requests.set(request, { ...made, [key]: (typeof before === "number" ? before : 0) + count });
  }
  return resolved;
}

/** How many of a request's Proposals the User accepted and rejected (`decideProposals`). */
export function decisionsOn(doc: Y.Doc, request: string): { accepted: number; rejected: number } {
  const made = requestsOf(doc).get(request);
  const count = (key: string) => {
    const value =
      typeof made === "object" && made !== null ? (made as Record<string, unknown>)[key] : 0;
    return typeof value === "number" ? value : 0;
  };
  return { accepted: count(DECISION_KEYS.accept), rejected: count(DECISION_KEYS.reject) };
}

/** Whether the assistant said a request's change was asked only to take text out, or revises one that was (#2356). */
export function removesOnlyAsked(doc: Y.Doc, request: string): boolean {
  const made = proposalRequestOf(doc, request);
  return (
    (made?.source === "edit-with-ai" || made?.source === "answer-added") &&
    made.removesOnly === true
  );
}

/** Whether a request's change took out whole paragraphs that the User's words, read, don't all name (#3178). */
export function widerThanAsked(doc: Y.Doc, request: string): boolean {
  const made = proposalRequestOf(doc, request);
  return made?.source === "edit-with-ai" && made.widerThanAsked === true;
}

/** Records what made a request's Proposals, in the Mind's document beside its Blocks. */
export function recordProposalRequest(doc: Y.Doc, request: string, made: ProposalRequest): void {
  // A later part of the same edit records the request again: what an earlier part was held for stays.
  const earlier = proposalRequestOf(doc, request);
  const wider =
    made.source === "edit-with-ai" &&
    earlier?.source === "edit-with-ai" &&
    earlier.widerThanAsked === true;
  requestsOf(doc).set(request, { ...made, ...(wider && { widerThanAsked: true }) });
}

/** What made a request's Proposals, or null when the Mind doesn't say. */
export function proposalRequestOf(doc: Y.Doc, request: string): ProposalRequest | null {
  const value = requestsOf(doc).get(request);
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const { source, providerId, modelId, createdAt } = record;
  if (source === "word-change")
    return {
      source,
      author: isText(record.author) ? record.author : null,
      date: isText(record.date) ? record.date : null,
    };
  if (source === "outside-agent") {
    return isText(record.agent) && isText(record.pairingId) && isText(createdAt)
      ? {
          source,
          agent: record.agent,
          pairingId: record.pairingId,
          ...(isText(modelId) && { modelId }),
          createdAt,
          ...(record.requested === "edit" && { requested: "edit" as const }),
          ...(record.requested === "edit" &&
            isText(record.instruction) && { instruction: record.instruction }),
          ...(record.held === true && { held: true as const }),
          ...(record.staging === true && { staging: true as const }),
          ...(record.fixAsk === true && { fixAsk: true as const }),
        }
      : null;
  }
  if (!isText(providerId) || !isText(modelId) || !isText(createdAt)) return null;
  const made = { providerId, modelId, createdAt };
  if (source === "answer") {
    return isText(record.answerId) ? { ...made, source, answerId: record.answerId } : null;
  }
  const requested =
    record.requested === "edit" || record.requested === "write" ? record.requested : null;
  if (source === "answer-added") {
    const action = editActions.find((each) => each === record.action);
    return {
      ...made,
      source,
      ...(requested && { requested }),
      ...(action && { action }),
      ...(typeof record.instruction === "string" && { instruction: record.instruction }),
      ...(record.removesOnly === true && { removesOnly: true }),
    };
  }
  if (source === "comparison-table") {
    return isText(record.tableId) ? { ...made, source, tableId: record.tableId } : null;
  }
  if (source === "research") {
    return isText(record.taskId) ? { ...made, source, taskId: record.taskId } : null;
  }
  if (source !== "edit-with-ai") return null;
  const action = editActions.find((each) => each === record.action);
  return {
    ...made,
    source,
    ...(action && { action }),
    ...(typeof record.instruction === "string" && { instruction: record.instruction }),
    ...(isText(record.reason) && { reason: record.reason }),
    ...(requested && { requested }),
    ...(record.removesOnly === true && { removesOnly: true }),
    ...(record.widerThanAsked === true && { widerThanAsked: true }),
    ...(record.keepsLeftOut === true && { keepsLeftOut: true }),
  };
}

/**
 * The record of AI use's entries (#292) for Proposals just accepted: one per
 * Proposal that added text which stays, with the model that wrote it and the
 * Blocks holding it. A Proposal that only removed words wrote nothing, and
 * one from an Answer's Regenerate stays in its Answer, which isn't recorded
 * (an Answer in a Mind is the AI's as it is), nor does someone's change
 * imported from a Word file (#108). An Answer from the assistant made into a
 * new Mind (#201) is recorded as an Answer added, a comparison table (#98) as
 * one accepted, a Research Task's draft (#130) as the assistant's change
 * accepted, and an outside agent's change (#352) with the agent's name and no
 * model, which IncarnaMind can't know.
 */
export function aiUseOfAccepted(
  doc: Y.Doc,
  mindId: string,
  accepted: readonly ResolvedProposal[],
  occurredAt: string,
): RecordAiUseInput[] {
  return accepted
    .filter((proposal) => proposal.characters > 0)
    .flatMap((proposal): RecordAiUseInput[] => {
      const made = proposalRequestOf(doc, proposal.request);
      // An Answer is recorded as it is; someone's change in a Word file isn't the AI's at all.
      if (made?.source === "answer" || made?.source === "word-change") return [];
      if (made?.source === "outside-agent") {
        return [
          {
            mindId,
            kind: "outside-agent-change-accepted",
            providerId: null,
            modelId: made.modelId ?? null,
            agent: made.agent,
            characters: proposal.characters,
            blockIds: proposal.blockIds,
            occurredAt,
          },
        ];
      }
      return [
        {
          mindId,
          kind:
            made?.source === "answer-added"
              ? "answer-added"
              : made?.source === "comparison-table"
                ? "comparison-table-accepted"
                : made?.source === "research"
                  ? "assistant-change-accepted"
                  : "edit-with-ai-accepted",
          providerId: made?.providerId ?? null,
          modelId: made?.modelId ?? null,
          characters: proposal.characters,
          blockIds: proposal.blockIds,
          occurredAt,
        },
      ];
    });
}

/** Rolls back temporary staged outside-agent Proposals left behind by a crash before accept (#3839). */
export function cleanStagedProposals(blocks: Y.XmlFragment): boolean {
  const { doc } = blocks;
  if (!doc) return false;
  const staged = (ref: ProposalRef) => {
    const made = proposalRequestOf(doc, ref.request);
    return made?.source === "outside-agent" && made.staging === true;
  };
  if (!pendingProposals(blocks).some(staged)) return false;
  return resolveProposals(blocks, staged, "reject").length > 0;
}
