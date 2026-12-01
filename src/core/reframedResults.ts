import { createHash, randomUUID } from "node:crypto";
import { readJudgedWith } from "../shared/claimChecks";
import { isRecord } from "../shared/record";
import { framingTitle, reframedNow } from "./answers/checks/standing";
import type { JudgedWith } from "./api";
import type { MindContent } from "./mindContent";
import type { Database } from "./storage";

/** A Note's results that read otherwise now, as `reframedNow` gives them, by the result's id. */
export type ReframedResults = Readonly<Record<string, JudgedWith>>;

/** The record a result keeps of what it was judged with, as a stored row writes it. */
const JUDGED_WITH = "judgedWith";

/** What the results were worked out from: the Note's stored rows, and what of its title frames. */
const digestOf = (storedKey: string, title: string) =>
  createHash("sha256")
    .update(JSON.stringify([storedKey, framingTitle(title)]))
    .digest("base64url")
    .slice(0, 22);

function readResults(text: string): ReframedResults | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const results: Record<string, JudgedWith> = {};
  for (const [id, judged] of Object.entries(value)) {
    const read = readJudgedWith(judged);
    if (read) results[id] = read;
  }
  return results;
}

/**
 * Each Note's results that read otherwise now than what they were judged with, kept for Home's rows
 * so Home reads them without reading the whole Note (#3986, #3822). Worked out from the Note once
 * it is stored (`keep`); one stored to since, or never worked out, as a Note from before this was
 * kept, is worked out when it is asked for (`of`): at once from its document when it is loaded or
 * holds no such record, else in the background, one Note at a time, and `known` hears of it.
 */
export function createReframedResults(options: {
  db: Database;
  now: () => string;
  content: Pick<MindContent, "storedKey" | "isLoaded" | "peek" | "storedHolds" | "inspectStored">;
  /** The Note's title, or null once it is deleted. */
  title(mindId: string): string | null;
  known(mindId: string): void;
  reportError(error: unknown): void;
}) {
  const { db, now, content } = options;
  const waiting = new Set<string>();
  const failed = new Set<string>();
  let working = false;
  let closed = false;

  const store = (mindId: string, key: string, results: ReframedResults) => {
    const at = now();
    db.run(
      `INSERT INTO mind_reframed_results (id, mind_id, stored_key, results, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (mind_id) WHERE deleted_at IS NULL DO UPDATE SET
         stored_key = excluded.stored_key, results = excluded.results, updated_at = excluded.updated_at`,
      [randomUUID(), mindId, key, JSON.stringify(results), at, at],
    );
  };

  /** What is kept of the Note's results while it is what they were worked out from. */
  const kept = (mindId: string, key: string): ReframedResults | null => {
    const row = db.get<{ stored_key: string; results: string }>(
      "SELECT stored_key, results FROM mind_reframed_results WHERE mind_id = ? AND deleted_at IS NULL",
      [mindId],
    );
    return row?.stored_key === key ? readResults(row.results) : null;
  };

  const workedOut = (title: string) => (blocks: Parameters<typeof reframedNow>[0]) =>
    Object.fromEntries(reframedNow(blocks, title));

  const workOut = async (mindId: string) => {
    const title = options.title(mindId);
    const storedKey = content.storedKey(mindId);
    if (title === null || storedKey === null) return;
    let results: ReframedResults;
    try {
      results = await content.inspectStored(mindId, async ({ blocks }) => workedOut(title)(blocks));
    } catch (error) {
      failed.add(mindId);
      options.reportError(
        new Error(`Mind ${mindId}: working out its results' frames for Home failed`, {
          cause: error,
        }),
      );
      return;
    }
    if (closed) return;
    // Stored to or renamed while it was read: what it read may not be what is stored.
    if (content.storedKey(mindId) !== storedKey || options.title(mindId) !== title) {
      wait(mindId);
      return;
    }
    store(mindId, digestOf(storedKey, title), results);
    options.known(mindId);
  };

  const work = async () => {
    working = true;
    try {
      for (let [next] = waiting; next !== undefined && !closed; [next] = waiting) {
        waiting.delete(next);
        await workOut(next);
      }
    } finally {
      working = false;
    }
  };

  const wait = (mindId: string) => {
    if (closed || failed.has(mindId)) return;
    waiting.add(mindId);
    if (!working) void work();
  };

  return {
    /**
     * The Note's results that read otherwise now, as stored; null while they are worked out, which
     * `known` tells of.
     */
    of(mindId: string): ReframedResults | null {
      const title = options.title(mindId);
      if (title === null) return {};
      const storedKey = content.storedKey(mindId);
      const key = storedKey === null ? null : digestOf(storedKey, title);
      const known = key === null ? null : kept(mindId, key);
      if (known) return known;
      if (content.isLoaded(mindId)) {
        const results = content.peek(mindId, workedOut(title));
        if (key !== null) store(mindId, key, results);
        return results;
      }
      if (key !== null && !content.storedHolds(mindId, JUDGED_WITH)) {
        store(mindId, key, {});
        return {};
      }
      wait(mindId);
      return null;
    },

    /** Works the Note's results out from what is stored of it, once its changes are stored. */
    keep(mindId: string): void {
      const title = options.title(mindId);
      const storedKey = content.storedKey(mindId);
      if (title === null || storedKey === null) return;
      const key = digestOf(storedKey, title);
      if (kept(mindId, key)) return;
      store(mindId, key, content.peek(mindId, workedOut(title)));
    },

    /** The Note's stored rows were compacted: what was worked out from them still holds. */
    compacted(mindId: string, { before, after }: { before: string; after: string }): void {
      const title = options.title(mindId);
      if (title === null) return;
      db.run(
        `UPDATE mind_reframed_results SET stored_key = ?, updated_at = ?
         WHERE mind_id = ? AND stored_key = ? AND deleted_at IS NULL`,
        [digestOf(after, title), now(), mindId, digestOf(before, title)],
      );
    },

    close(): void {
      closed = true;
      waiting.clear();
    },
  };
}
