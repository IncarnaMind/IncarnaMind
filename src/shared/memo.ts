import * as Y from "yjs";
import { MIND_CHECK_READ_FIELD, MIND_CHECK_UNREAD_FIELD, MIND_SETTINGS_FIELD } from "../core/api";
import { isCheckKey } from "./markKeys";
import { MIND_CHECK_KEY, WORKBOOK_ROWS_KEY } from "./mindCheck";

/**
 * A pure function's results for at least the last `size` inputs it was given, by `key`, and at most
 * twice as many: a long Note's paragraphs are read again on every change, and all but the one typed
 * in read the same. A result used again stays where it is: moved to the end of its `Map` each time,
 * as "0" would be among a sheet's thousands of labels, it leaves a gap every later look-up walks past.
 */
export function memoized<Args extends unknown[], Result>(
  size: number,
  key: (...args: Args) => string,
  compute: (...args: Args) => Result,
): (...args: Args) => Result {
  let recent = new Map<string, { value: Result }>();
  let older = recent;
  return (...args: Args) => {
    const id = key(...args);
    const known = recent.get(id);
    if (known) return known.value;
    const kept = older.get(id) ?? { value: compute(...args) };
    if (recent.size >= size) {
      older = recent;
      recent = new Map();
    }
    recent.set(id, kept);
    return kept.value;
  };
}

interface Placed {
  readonly parent: Placed | null;
}

interface BlockReads {
  reads: WeakMap<Placed, Map<unknown, unknown>>;
  /** `perBlockText`'s reads, which a change that only puts or takes a check's marks leaves standing. */
  textReads: WeakMap<Placed, Map<unknown, unknown>>;
  /** `perElement`'s reads, by the element read. */
  elementReads: WeakMap<Placed, Map<unknown, unknown>>;
  /** `perNote`'s reads, with the count of changes they were read at. */
  noteReads: Map<unknown, { at: number; blocks: Y.XmlFragment; value: unknown }>;
  /** Changes so far that did more than put or take a check's marks or write its record. */
  noteChanges: number;
  /** Transactions whose observers have been called: what they changed is read afresh since. */
  told: WeakSet<Y.Transaction>;
  changing: WeakMap<Y.Transaction, Changing>;
}

/** What a transaction still going on has changed so far, counted as `changingNow` counts it. */
interface Changing {
  types: number;
  deletions: number;
  blocks: Set<Placed>;
  /** Each changed type and every element it is in. */
  within: Set<Placed>;
}

const documents = new WeakMap<Y.Doc, BlockReads>();

function blockOf(type: Placed): Placed | null {
  let at = type;
  for (let parent = at.parent; parent !== null; parent = at.parent) {
    if (parent.parent === null) return at;
    at = parent;
  }
  return null;
}

function changedBlocks(transaction: Y.Transaction): Set<Placed> {
  const blocks = new Set<Placed>();
  for (const type of transaction.changed.keys()) {
    const block = blockOf(type);
    if (block) blocks.add(block);
  }
  return blocks;
}

function changedWithin(transaction: Y.Transaction): Set<Placed> {
  const within = new Set<Placed>();
  for (const type of transaction.changed.keys()) {
    for (let at: Placed | null = type; at !== null && !within.has(at); at = at.parent)
      within.add(at);
  }
  return within;
}

/**
 * What a transaction changed only by putting or taking a check's marks, which are formats of their
 * own keys (`isCheckKey`): each type every struct it wrote or deleted in is one of those, and
 * whether all it did besides is write the Note's check record.
 */
function markedOnly(transaction: Y.Transaction): { marked: Set<Placed>; checkOnly: boolean } {
  const marked = new Set<Placed>();
  const other = new Set<Placed>();
  const settings = transaction.doc.share.get(MIND_SETTINGS_FIELD);
  const checkRead = transaction.doc.share.get(MIND_CHECK_READ_FIELD);
  const checkUnread = transaction.doc.share.get(MIND_CHECK_UNREAD_FIELD);
  let checkOnly = true;
  const visit = (struct: Y.Item | Y.GC | Y.Skip) => {
    if (!(struct instanceof Y.Item) || !(struct.parent instanceof Y.AbstractType)) {
      checkOnly = false;
      return;
    }
    if (struct.content instanceof Y.ContentFormat && isCheckKey(struct.content.key)) {
      marked.add(struct.parent);
      return;
    }
    other.add(struct.parent);
    if (
      struct.parent !== checkRead &&
      struct.parent !== checkUnread &&
      (struct.parent !== settings ||
        (struct.parentSub !== MIND_CHECK_KEY && struct.parentSub !== WORKBOOK_ROWS_KEY))
    ) {
      checkOnly = false;
    }
  };
  const within = (structs: (Y.Item | Y.GC | Y.Skip)[], from: number, to: number) => {
    const last = structs.at(-1);
    if (!last || from >= to || from >= last.id.clock + last.length) return;
    for (let at = Y.findIndexSS(structs, from); at < structs.length; at++) {
      const struct = structs[at];
      if (!struct || struct.id.clock >= to) break;
      visit(struct);
    }
  };
  const { store } = transaction.doc;
  for (const [client, structs] of store.clients)
    within(structs, transaction.beforeState.get(client) ?? 0, Number.POSITIVE_INFINITY);
  for (const [client, deleted] of transaction.deleteSet.clients) {
    const structs = store.clients.get(client);
    if (structs) for (const { clock, len } of deleted) within(structs, clock, clock + len);
    else checkOnly = false;
  }
  for (const type of other) marked.delete(type);
  return { marked, checkOnly };
}

function deletionsIn(transaction: Y.Transaction): number {
  let count = 0;
  for (const deleted of transaction.deleteSet.clients.values()) count += deleted.length;
  return count;
}

function readsOf(doc: Y.Doc): BlockReads {
  const known = documents.get(doc);
  if (known) return known;
  const made: BlockReads = {
    reads: new WeakMap(),
    textReads: new WeakMap(),
    elementReads: new WeakMap(),
    noteReads: new Map(),
    noteChanges: 0,
    told: new WeakSet(),
    changing: new WeakMap(),
  };
  // Before the observers run, since they read the Blocks too.
  doc.on("beforeObserverCalls", (transaction) => {
    const { marked, checkOnly } = markedOnly(transaction);
    if (!checkOnly) made.noteChanges += 1;
    for (const type of transaction.changed.keys()) {
      const block = blockOf(type);
      if (!block) continue;
      made.reads.delete(block);
      if (!marked.has(type)) made.textReads.delete(block);
    }
    for (const element of changedWithin(transaction)) made.elementReads.delete(element);
    made.told.add(transaction);
  });
  documents.set(doc, made);
  return made;
}

/**
 * Whether a transaction whose observers haven't been called yet has changed the Block, or made
 * it: what it reads now isn't kept. That is the one still going on, and one an observer started,
 * which runs at once but is told only once the observers of the one before it are done.
 */
function changingNow(
  state: BlockReads,
  block: Y.XmlElement,
  doc: Y.Doc,
  changed: (known: Changing) => Set<Placed> = (known) => known.blocks,
): boolean {
  for (const transaction of doc._transactionCleanups) {
    if (state.told.has(transaction)) continue;
    const item = block._item;
    if (item === null || item.id.clock >= (transaction.beforeState.get(item.id.client) ?? 0))
      return true;
    // A type changed again is already counted, and one made in the transaction counts through the
    // type it was put in. A deleted type leaves `changed`, so its size alone can come back to an
    // earlier count; deletions only add up.
    const types = transaction.changed.size;
    const deletions = deletionsIn(transaction);
    let known = state.changing.get(transaction);
    if (known?.types !== types || known.deletions !== deletions) {
      known = {
        types,
        deletions,
        blocks: changedBlocks(transaction),
        within: changedWithin(transaction),
      };
      state.changing.set(transaction, known);
    }
    if (changed(known).has(block)) return true;
  }
  return false;
}

/**
 * `read` of a top-level Block of a Note's document, read again only once a change touches that
 * Block: a long Note is read again on every change, and all but the Blocks it changed read the
 * same. `read` must depend only on the Block; any other element is read each time.
 */
export function perBlock<T>(read: (block: Y.XmlElement) => T): (block: Y.XmlElement) => T {
  return keptPerBlock(read, (state) => state.reads);
}

/**
 * As `perBlock`, for a read that doesn't read a check's marks: a change that only puts or takes
 * them leaves it standing, so marking some cells of a long table reads none of it again (#3948).
 */
export function perBlockText<T>(read: (block: Y.XmlElement) => T): (block: Y.XmlElement) => T {
  return keptPerBlock(read, (state) => state.textReads);
}

/**
 * `read` of any element of a Note's document, read again only once a change touches the element
 * or something in it: marking some cells of a long table reads only those cells again (#3948).
 * `read` must depend only on the element.
 */
export function perElement<T>(read: (element: Y.XmlElement) => T): (element: Y.XmlElement) => T {
  return (element) => {
    const doc = element.doc;
    if (doc === null) return read(element);
    const state = readsOf(doc);
    if (changingNow(state, element, doc, (known) => known.within)) return read(element);
    const known = state.elementReads.get(element);
    if (known?.has(read)) return known.get(read) as T;
    const value = read(element);
    if (known) known.set(read, value);
    else state.elementReads.set(element, new Map([[read, value]]));
    return value;
  };
}

/**
 * Count of non-check changes on `blocks`'s document (`-1` when detached or inside an uncommitted
 * non-check transaction): callers can key derived check state on it and drop it on any real edit (#4232).
 */
export function noteChangeCount(blocks: Y.XmlFragment): number {
  const doc = blocks.doc;
  if (doc === null) return -1;
  const state = readsOf(doc);
  for (const transaction of doc._transactionCleanups)
    if (!state.told.has(transaction) && !markedOnly(transaction).checkOnly) return -1;
  return state.noteChanges;
}

/**
 * `read` of a Note's Blocks, read again only once a change does more than put or take a check's
 * marks or write its record: a check reads what the Note says once, not once for each report it
 * lands (#3948). `read` may read anything of the Note's document but those marks and that record.
 */
export function perNote<T>(read: (blocks: Y.XmlFragment) => T): (blocks: Y.XmlFragment) => T {
  return (blocks) => {
    const doc = blocks.doc;
    if (doc === null) return read(blocks);
    const state = readsOf(doc);
    for (const transaction of doc._transactionCleanups)
      if (!state.told.has(transaction) && !markedOnly(transaction).checkOnly) return read(blocks);
    const known = state.noteReads.get(read);
    if (known?.blocks === blocks && known.at === state.noteChanges) return known.value as T;
    const value = read(blocks);
    state.noteReads.set(read, { at: state.noteChanges, blocks, value });
    return value;
  };
}

function keptPerBlock<T>(
  read: (block: Y.XmlElement) => T,
  readsIn: (state: BlockReads) => WeakMap<Placed, Map<unknown, unknown>>,
): (block: Y.XmlElement) => T {
  return (block) => {
    const doc = block.doc;
    if (doc === null || block.parent?.parent !== null) return read(block);
    const state = readsOf(doc);
    if (changingNow(state, block, doc)) return read(block);
    const reads = readsIn(state);
    const known = reads.get(block);
    if (known?.has(read)) return known.get(read) as T;
    const value = read(block);
    if (known) known.set(read, value);
    else reads.set(block, new Map([[read, value]]));
    return value;
  };
}
