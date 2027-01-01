/**
 * Words the User typed into a Block reach the core a moment after the keystroke. A program's write
 * that removes the Block in that moment was made without them, and Yjs drops words typed into a
 * Block already removed (#4632). The window that typed still holds the Block with its words: it
 * puts the Block back, in the same transaction as the write, so one Undo of the write takes back
 * both, and a Redo does both again. A write that moves the Block, a list item too, adding one Block
 * with exactly its words, takes the typing where the Block now stands instead. A paragraph with a
 * line break or an inline element (a formula, a Citation) isn't followed: it is put back.
 */
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD } from "../../core/api";

type DeleteSet = ReturnType<typeof Y.decodeUpdate>["ds"];

/** A removed Block that holds typing, as the window had it before the write. */
interface Kept {
  item: Y.Item;
  copy: Y.XmlElement;
  /** Its words as the core had them, with what was typed at each place, when it is one line. */
  line: { words: string; typed: { at: number; text: string }[] } | null;
}

const isWords = (item: Y.Item) =>
  item.content instanceof Y.ContentString || item.content instanceof Y.ContentEmbed;

/**
 * Where the words this window typed and the core didn't have when it wrote `ds` start in `item`,
 * else its length. Yjs joins keystrokes into one item, so an item the core has may end in ones it
 * hasn't.
 */
function seenLength(item: Y.Item, ds: DeleteSet, client: number): number {
  if (item.deleted || item.id.client !== client || !isWords(item)) return item.length;
  let end = item.id.clock;
  for (const range of ds.clients.get(client) ?? []) {
    if (range.clock <= end && end < range.clock + range.len) end = range.clock + range.len;
  }
  return Math.min(item.length, end - item.id.clock);
}

function holdsUnseen(type: Y.XmlElement | Y.XmlText, ds: DeleteSet, client: number): boolean {
  for (let item = type._start; item; item = item.right) {
    if (seenLength(item, ds, client) < item.length) return true;
    const child = item.deleted ? null : item.content;
    if (child instanceof Y.ContentType) {
      const inner = child.type;
      if (
        (inner instanceof Y.XmlElement || inner instanceof Y.XmlText) &&
        holdsUnseen(inner, ds, client)
      )
        return true;
    }
  }
  return false;
}

/** The Block that holds the words, through Blocks that hold one Block: a list, its one item. */
function holderOf(element: Y.XmlElement): Y.XmlElement {
  const [only, ...rest] = element.toArray();
  return only instanceof Y.XmlElement && rest.length === 0 ? holderOf(only) : element;
}

/** A one-line Block's words as the core had them, and what was typed where, else null. */
function lineOf(block: Y.XmlElement, ds: DeleteSet, client: number): Kept["line"] {
  const [text, ...rest] = holderOf(block).toArray();
  if (!(text instanceof Y.XmlText) || rest.length > 0) return null;
  let words = "";
  const typed: { at: number; text: string }[] = [];
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) {
      if (!item.deleted && isWords(item)) return null;
      continue;
    }
    const seen = seenLength(item, ds, client);
    words += item.content.str.slice(0, seen);
    const each = item.content.str.slice(seen);
    if (each === "") continue;
    if (typed.at(-1)?.at === words.length) (typed.at(-1) as { text: string }).text += each;
    else typed.push({ at: words.length, text: each });
  }
  return { words, typed };
}

/** The Blocks `ds` removes that hold typing, outermost first, as they are before the write. */
function keptIn(parent: Y.XmlFragment | Y.XmlElement, ds: DeleteSet, client: number): Kept[] {
  const kept: Kept[] = [];
  for (let item = parent._start; item; item = item.right) {
    const element = item.deleted ? null : item.content;
    if (!(element instanceof Y.ContentType) || !(element.type instanceof Y.XmlElement)) continue;
    const block = element.type;
    if (!Y.isDeleted(ds, item.id)) kept.push(...keptIn(block, ds, client));
    else if (holdsUnseen(block, ds, client))
      kept.push({ item, copy: block.clone(), line: lineOf(block, ds, client) });
  }
  return kept;
}

/** A one-line Block's words without their formatting: a program's added words carry marks. */
const plainWords = (element: Y.XmlElement): string | null => {
  const [text, ...rest] = element.toArray();
  return text instanceof Y.XmlText && rest.length === 0
    ? text
        .toDelta()
        .map((op: { insert: unknown }) => op.insert)
        .join("")
    : null;
};

/**
 * The one Block this transaction added with exactly the kept Block's words, of any kind: a program
 * that turns a paragraph into a heading also removes it and adds one. A write that removes the
 * paragraph and adds the same words elsewhere for another reason takes the typing too. Else null.
 */
function movedTo(kept: Kept, transaction: Y.Transaction): Y.XmlText | null {
  const { line } = kept;
  const parent = kept.item.parent;
  if (
    !line ||
    line.words === "" ||
    !(parent instanceof Y.XmlFragment || parent instanceof Y.XmlElement)
  )
    return null;
  const found: Y.XmlText[] = [];
  const look = (from: Y.XmlFragment | Y.XmlElement) => {
    for (let item = from._start; item; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentType)) continue;
      const block = item.content.type;
      if (!(block instanceof Y.XmlElement)) continue;
      const added = item.id.clock >= (transaction.beforeState.get(item.id.client) ?? 0);
      if (added && plainWords(block) === line.words) found.push(block.get(0) as Y.XmlText);
      look(block);
    }
  };
  const note = parent.doc?.getXmlFragment(MIND_CONTENT_FIELD);
  if (note) look(note);
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** Puts the kept Block back after the nearest Block before it that stands, or its typing where it moved. */
function keep(kept: Kept, transaction: Y.Transaction): void {
  const moved = movedTo(kept, transaction);
  if (moved && kept.line) {
    for (const { at, text } of [...kept.line.typed].reverse()) moved.insert(at, text, {});
    return;
  }
  const parent = kept.item.parent;
  if (!(parent instanceof Y.XmlFragment || parent instanceof Y.XmlElement)) return;
  let before = kept.item.left;
  while (before && (before.deleted || !(before.content instanceof Y.ContentType)))
    before = before.left;
  const after = before ? (before.content as Y.ContentType).type : null;
  parent.insertAfter(after as Y.XmlElement | null, [kept.copy]);
}

/**
 * Applies a program's write `update` to `doc` as `origin`, keeping what it removed that holds this
 * window's typing (#4632). Returns the change to send the core when it kept any, else null.
 */
export function applyKeepingTyping(
  doc: Y.Doc,
  update: Uint8Array,
  origin: unknown,
): Uint8Array | null {
  const { ds } = Y.decodeUpdate(update);
  const kept =
    ds.clients.size === 0 ? [] : keptIn(doc.getXmlFragment(MIND_CONTENT_FIELD), ds, doc.clientID);
  if (kept.length === 0) {
    Y.applyUpdate(doc, update, origin);
    return null;
  }
  let sent: Uint8Array | null = null;
  const take = (change: Uint8Array) => {
    sent = change;
  };
  doc.on("update", take);
  try {
    doc.transact((transaction) => {
      Y.applyUpdate(doc, update);
      for (const each of kept) keep(each, transaction);
    }, origin);
  } finally {
    doc.off("update", take);
  }
  return sent;
}

const blockIdOf = (type: Y.XmlElement): unknown =>
  type._map.get(BLOCK_ID_ATTRIBUTE)?.content.getContent()[0];

/**
 * Whether a change from another copy puts back a Block one of `steps` removed, as the window that
 * typed in it does (#4632): taking that step back would bring the Block back twice.
 */
export function putsBack(
  events: readonly Y.YEvent<Y.AbstractType<unknown>>[],
  transaction: Y.Transaction,
  steps: readonly { deletions: DeleteSet }[],
): boolean {
  const added = new Set<unknown>();
  for (const event of events) {
    if (!(event instanceof Y.YXmlEvent)) continue;
    for (const item of event.changes.added) {
      if (item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlElement)
        added.add(blockIdOf(item.content.type));
    }
  }
  added.delete(undefined);
  if (added.size === 0) return false;
  let found = false;
  for (const { deletions } of steps) {
    Y.iterateDeletedStructs(transaction, deletions, (struct) => {
      const removed = struct instanceof Y.Item ? struct.content : null;
      if (removed instanceof Y.ContentType && removed.type instanceof Y.XmlElement)
        found ||= added.has(blockIdOf(removed.type));
    });
  }
  return found;
}
