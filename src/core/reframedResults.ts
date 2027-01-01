import { createHash, randomUUID } from "node:crypto";
import { readJudgedWith } from "../shared/claimChecks";
import { isRecord } from "../shared/record";
import { isUserTypingNow } from "./agents/passagesWithPauses";
import { reframedNowSliced } from "./answers/checks/judgedNowAsync";
import { reframedNow } from "./answers/checks/reframedNow";
import { framingTitle } from "./answers/checks/standing";
import type { JudgedWith } from "./api";
import type { MindContent } from "./mindContent";
import { isRefusedWrite } from "./refusedWrites";
import type { Database } from "./storage";

/** A Note's results that read otherwise now, as `reframedNow` gives them, by the result's id. */
export type ReframedResults = Readonly<Record<string, JudgedWith>>;

/** The record a result keeps of what it was judged with, as a stored row writes it. */
const JUDGED_WITH = "judgedWith";

/**
 * How many times one session works a Note's results out again after it failed, while the Note is
 * stored as it was, or open with its changes not stored: each failure is logged, and its row waits.
 */
const TRIES = 3;

/**
 * The key an open Note's failures count under while its changes aren't stored, as while storage
 * refuses writes: it has no stored rows to be keyed by until they are.
 */
const UNSTORED = "unstored";

/** The results kept; throws when what was kept can't be read. */
function readResults(text: string): ReframedResults {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error("What was kept isn't a record of results.");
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
  /**
   * This build's identity (`CoreAdapters.build`): what one build worked out, another works out
   * again, since its code may read what frames a sentence otherwise.
   */
  build: string;
  content: Pick<MindContent, "storedKey" | "isLoaded" | "peek" | "storedHolds" | "inspectStored">;
  /** The Note's title, or null once it is deleted. */
  title(mindId: string): string | null;
  known(mindId: string): void;
  reportError(error: unknown): void;
}) {
  const { db, now, content } = options;
  const waiting = new Set<string>();
  /** Each Note whose results failed to be worked out, as it was stored then, and how often. */
  const failed = new Map<string, { key: string; tries: number }>();
  /** What storage refused to keep: used until the Note is stored to again (#5195). */
  const unkept = new Map<string, { key: string; results: ReframedResults }>();
  let working = false;
  let closed = false;

  /** What the results were worked out from: this build, the Note's stored rows and its title. */
  const digestOf = (storedKey: string, title: string) =>
    createHash("sha256")
      .update(JSON.stringify([options.build, storedKey, framingTitle(title)]))
      .digest("base64url")
      .slice(0, 22);

  const failedOn = (mindId: string, key: string, error: unknown, doing: string) => {
    const before = failed.get(mindId);
    failed.set(mindId, { key, tries: before?.key === key ? before.tries + 1 : 1 });
    options.reportError(new Error(`Mind ${mindId}: ${doing} failed`, { cause: error }));
  };
  const givenUp = (mindId: string, key: string) => {
    const failure = failed.get(mindId);
    return failure !== undefined && failure.key === key && failure.tries >= TRIES;
  };

  const store = (mindId: string, key: string, results: ReframedResults) => {
    failed.delete(mindId);
    unkept.delete(mindId);
    const at = now();
    try {
      db.background(() =>
        db.run(
          `INSERT INTO mind_reframed_results (id, mind_id, stored_key, results, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (mind_id) WHERE deleted_at IS NULL DO UPDATE SET
             stored_key = excluded.stored_key, results = excluded.results, updated_at = excluded.updated_at`,
          [randomUUID(), mindId, key, JSON.stringify(results), at, at],
        ),
      );
    } catch (error) {
      if (!isRefusedWrite(error)) throw error;
      unkept.set(mindId, { key, results });
      options.reportError(error);
    }
  };

  /** What is kept of the Note's results while it is what they were worked out from. */
  const kept = (mindId: string, key: string): ReframedResults | null => {
    const held = unkept.get(mindId);
    if (held?.key === key) return held.results;
    const row = db.get<{ stored_key: string; results: string }>(
      "SELECT stored_key, results FROM mind_reframed_results WHERE mind_id = ? AND deleted_at IS NULL",
      [mindId],
    );
    if (row?.stored_key !== key) return null;
    try {
      return readResults(row.results);
    } catch (error) {
      options.reportError(
        new Error(`Mind ${mindId}: what was kept of its results' frames for Home can't be read`, {
          cause: error,
        }),
      );
      return null;
    }
  };

  const workedOut = (title: string) => (blocks: Parameters<typeof reframedNow>[0]) =>
    Object.fromEntries(reframedNow(blocks, title));

  const workOut = async (mindId: string) => {
    const title = options.title(mindId);
    const storedKey = content.storedKey(mindId);
    if (title === null || storedKey === null) return;
    const key = digestOf(storedKey, title);
    let results: ReframedResults;
    try {
      results = await content.inspectStored(mindId, async ({ blocks, yieldTurn }) =>
        Object.fromEntries(await reframedNowSliced(blocks, title, yieldTurn)),
      );
    } catch (error) {
      failedOn(mindId, key, error, "working out its results' frames for Home");
      return;
    }
    if (closed) return;
    // Stored to or renamed while it was read: what it read may not be what is stored.
    const nowTitle = options.title(mindId);
    const nowStored = content.storedKey(mindId);
    if (nowTitle === null || nowStored === null) return;
    if (nowStored !== storedKey || nowTitle !== title) {
      wait(mindId, digestOf(nowStored, nowTitle));
      return;
    }
    store(mindId, key, results);
    options.known(mindId);
  };

  let deferTimer: ReturnType<typeof setTimeout> | undefined;
  const work = async () => {
    working = true;
    try {
      for (let [next] = waiting; next !== undefined && !closed; [next] = waiting) {
        if (isUserTypingNow()) {
          clearTimeout(deferTimer);
          deferTimer = setTimeout(() => {
            deferTimer = undefined;
            if (!closed && !working && waiting.size > 0) void work();
          }, 300);
          deferTimer.unref?.();
          return;
        }
        waiting.delete(next);
        await workOut(next);
      }
    } finally {
      working = false;
    }
  };

  const wait = (mindId: string, key: string) => {
    if (closed || givenUp(mindId, key)) return;
    waiting.add(mindId);
    if (!working) void work();
  };

  const resultsOf = (mindId: string): ReframedResults | null => {
    const title = options.title(mindId);
    if (title === null) return {};
    const storedKey = content.storedKey(mindId);
    const key = storedKey === null ? null : digestOf(storedKey, title);
    const known = key === null ? null : kept(mindId, key);
    if (known) return known;
    if (givenUp(mindId, key ?? UNSTORED)) return null;
    if (content.isLoaded(mindId)) {
      try {
        const results = content.peek(mindId, workedOut(title));
        if (key !== null) store(mindId, key, results);
        return results;
      } catch (error) {
        failedOn(mindId, key ?? UNSTORED, error, "working out its open results' frames for Home");
        return null;
      }
    }
    if (key === null) return null;
    if (!content.storedHolds(mindId, JUDGED_WITH)) {
      store(mindId, key, {});
      return {};
    }
    wait(mindId, key);
    return null;
  };

  return {
    /**
     * The Note's results that read otherwise now, as stored; null while they are worked out, which
     * `known` tells of, or when that failed: tried again on a later read, `TRIES` times at most.
     */
    of(mindId: string): ReframedResults | null {
      try {
        return resultsOf(mindId);
      } catch (error) {
        options.reportError(
          new Error(`Mind ${mindId}: reading its results' frames for Home failed`, {
            cause: error,
          }),
        );
        return null;
      }
    },

    /** Works the Note's results out from what is stored of it, once its changes are stored. */
    keep(mindId: string, sync = false): void {
      let key: string | null = null;
      try {
        const title = options.title(mindId);
        const storedKey = content.storedKey(mindId);
        if (title === null || storedKey === null) return;
        key = digestOf(storedKey, title);
        if (kept(mindId, key)) return;
        if (!sync) {
          wait(mindId, key);
          return;
        }
        store(mindId, key, content.peek(mindId, workedOut(title)));
      } catch (error) {
        // Its row is worked out when it is read next, as for a Note nothing was kept of.
        if (key !== null) failedOn(mindId, key, error, "keeping its results' frames for Home");
        else options.reportError(error);
      }
    },

    /** The Note's stored rows were compacted: what was worked out from them still holds. */
    compacted(mindId: string, { before, after }: { before: string; after: string }): void {
      const title = options.title(mindId);
      if (title === null) return;
      const [was, is] = [digestOf(before, title), digestOf(after, title)];
      const held = unkept.get(mindId);
      if (held?.key === was) unkept.set(mindId, { ...held, key: is });
      db.background(() =>
        db.run(
          `UPDATE mind_reframed_results SET stored_key = ?, updated_at = ?
           WHERE mind_id = ? AND stored_key = ? AND deleted_at IS NULL`,
          [is, now(), mindId, was],
        ),
      );
    },

    close(): void {
      closed = true;
      clearTimeout(deferTimer);
      waiting.clear();
    },
  };
}
