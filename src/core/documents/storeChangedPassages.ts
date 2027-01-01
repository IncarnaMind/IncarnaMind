import type { Database } from "../storage";
import type { PageText } from "./passages";
import type { ProcessedPassage } from "./processing";

export interface StoreChangesDeps {
  db: Database;
  at: string;
  insertPages(pages: readonly PageText[]): void;
  insertPassages(passages: ProcessedPassage[]): void;
  /** Writes a kept Passage's index entries again, from its words as built now. */
  indexAgain(seq: number, passage: ProcessedPassage): void;
}

interface StoredPassage {
  seq: number;
  position: number;
  page_from: number | null;
  page_to: number | null;
  window_from: number;
  window_to: number;
  text: string;
}

const linesOf = (text: string) =>
  text.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));

/**
 * The stored Passage each added one takes the place of, both lists between the same two kept
 * Passages: one that shares a line with it, else, where there are as many of both, the one in the
 * same order.
 */
function placesOf(
  gone: readonly StoredPassage[],
  added: readonly ProcessedPassage[],
): Map<ProcessedPassage, StoredPassage> {
  const places = new Map<ProcessedPassage, StoredPassage>();
  if (gone.length === added.length) {
    added.forEach((passage, index) => {
      places.set(passage, gone[index] as StoredPassage);
    });
    return places;
  }
  let from = 0;
  for (const passage of added) {
    const lines = new Set(linesOf(passage.text));
    const at = gone.findIndex(
      (stored, index) => index >= from && linesOf(stored.text).some((line) => lines.has(line)),
    );
    if (at === -1) continue;
    places.set(passage, gone[at] as StoredPassage);
    from = at + 1;
  }
  return places;
}

/** Finds the stored Passages that new ones still read as, each after the one found before it. */
function keeper(stored: readonly StoredPassage[]) {
  const waiting = new Map<string, number[]>();
  const wait = (key: string, index: number) => {
    const indexes = waiting.get(key);
    if (indexes) indexes.push(index);
    else waiting.set(key, [index]);
  };
  const keyOf = (text: string, from: number | null, to: number | null) =>
    JSON.stringify([text, from, to]);
  stored.forEach((row, index) => {
    wait(keyOf(row.text, row.page_from, row.page_to), index);
    wait(row.text, index);
  });
  let last = -1;
  const next = (key: string): number | undefined => {
    const indexes = waiting.get(key);
    while (indexes && indexes.length > 0 && (indexes[0] as number) <= last) indexes.shift();
    return indexes?.[0];
  };
  return (passage: ProcessedPassage): number | undefined => {
    // Its Units can have other numbers now, though it reads the same (#5198).
    const index = next(keyOf(passage.text, passage.pageFrom, passage.pageTo)) ?? next(passage.text);
    if (index !== undefined) last = index;
    return index;
  };
}

const unit = (page: number | null) => (page === null ? null : BigInt(page));

/**
 * Keeps each live Passage that `passages` still holds, in the same order, moving it to its new
 * position, Units and window. One that reads otherwise keeps its id, which Citations point at, and
 * takes its new text, to be embedded again; the rest are dropped or added. Returns whether any
 * changed its text, was dropped or added.
 */
export function storeChangedPassages(
  deps: StoreChangesDeps,
  documentId: string,
  passages: readonly ProcessedPassage[],
): boolean {
  const { db, at } = deps;
  const stored = db.all<StoredPassage>(
    `SELECT seq, position, page_from, page_to, window_from, window_to, text FROM passages
     WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
    [documentId],
  );
  const keep = keeper(stored);
  const move = (row: StoredPassage, passage: ProcessedPassage) => {
    if (
      row.position === passage.position &&
      row.page_from === passage.pageFrom &&
      row.page_to === passage.pageTo &&
      row.window_from === passage.windowFrom &&
      row.window_to === passage.windowTo
    )
      return;
    db.run(
      `UPDATE passages SET position = ?, page_from = ?, page_to = ?, window_from = ?,
         window_to = ?, updated_at = ? WHERE seq = ?`,
      [
        BigInt(passage.position),
        unit(passage.pageFrom),
        unit(passage.pageTo),
        BigInt(passage.windowFrom),
        BigInt(passage.windowTo),
        at,
        BigInt(row.seq),
      ],
    );
  };
  const dropped: number[] = [];
  const added: ProcessedPassage[] = [];
  let reworded = false;
  let waiting: ProcessedPassage[] = [];
  let last = -1;
  const settleUpTo = (index: number) => {
    const gone = stored.slice(last + 1, index);
    const places = placesOf(gone, waiting);
    const taken = new Set(places.values());
    for (const passage of waiting) {
      const row = places.get(passage);
      if (!row) {
        added.push(passage);
        continue;
      }
      move(row, passage);
      db.run(
        `UPDATE passages SET text = ?, embedding = NULL, embedding_b = NULL, updated_at = ?
         WHERE seq = ?`,
        [passage.text, at, BigInt(row.seq)],
      );
      deps.indexAgain(row.seq, passage);
      reworded = true;
    }
    for (const row of gone) if (!taken.has(row)) dropped.push(row.seq);
    waiting = [];
  };
  for (const passage of passages) {
    const index = keep(passage);
    if (index === undefined) {
      waiting.push(passage);
      continue;
    }
    // Its own words are those past what it repeats of the Passage before it, which changed.
    const follows = waiting.length === 0 && index === last + 1;
    settleUpTo(index);
    const row = stored[index] as StoredPassage;
    move(row, passage);
    if (!follows) deps.indexAgain(row.seq, passage);
    last = index;
  }
  settleUpTo(stored.length);
  if (dropped.length > 0) {
    db.run(
      `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL, embedding_b = NULL
       WHERE seq IN (SELECT value FROM json_each(?))`,
      [at, at, JSON.stringify(dropped)],
    );
  }
  deps.insertPassages(added);
  return reworded || dropped.length > 0 || added.length > 0;
}
