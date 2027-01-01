/**
 * The copies of the Library's database IncarnaMind keeps on this computer: which are due and which
 * go. The host makes them (`LibraryCopyStore`), away from the User's work: once the database has
 * stood still for a minute, with no Meeting recording, check or AI request running.
 */
import type { LibraryDamage } from "./api";
import type { Database } from "./storage";

export interface LibraryCopy {
  id: string;
  madeAt: string;
  bytes: number;
  /** Made before a new version's first migrations. */
  beforeUpdate: boolean;
}

export type LibraryCopyOutcome = "made" | "no-room" | "damaged" | "failed";

export interface LibraryCopyStore {
  /** The copies there are, newest first. */
  list(): Promise<LibraryCopy[]>;
  /** `replacing`: every older copy goes once this one is made, so it may use the disk's last room. */
  make(options: { replacing: boolean }): Promise<LibraryCopyOutcome>;
  remove(ids: readonly string[]): Promise<void>;
  /** The newest copy that opens whole, or null. */
  newestGood(): Promise<LibraryCopy | null>;
  /** When the database was last written, as an ISO time. */
  changedAt(): Promise<string>;
}

export interface LibraryCopiesAdapter {
  store: LibraryCopyStore;
  /** The User opened a damaged Library as it is: no copy is made of it, and none goes. */
  paused?: boolean;
  /** How long the database stands still first, in ms (default one minute). */
  quietMs?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY = 3;
const KEPT_DAYS = 7;
const TOGETHER_BYTES = 1024 ** 3;
const QUIET_MS = 60_000;
const TRY_AGAIN_MS = 60 * 60 * 1000;
const REPLACE_ALL = "libraryCopies.replaceAll";

/** Which of `copies`, newest first, go now that the newest was made. */
export function copiesToRemove(
  copies: readonly LibraryCopy[],
  now: string,
  replacing: boolean,
): string[] {
  const [newest, ...older] = copies.filter((copy) => ageOf(copy, now) >= 0);
  if (!newest) return [];
  if (replacing) {
    if (copies[0] === newest) return copies.slice(1).map((copy) => copy.id);
    return copies.filter((copy) => copy.id !== newest.id).map((copy) => copy.id);
  }
  const young = older.filter((copy) => ageOf(copy, now) < KEPT_DAYS * DAY_MS);
  const update = young.find((copy) => copy.beforeUpdate);
  const daily = young.filter((copy) => !copy.beforeUpdate).slice(0, DAILY - 1);
  const together = [newest, ...daily, ...(update ? [update] : [])];
  const kept = new Set(
    together.reduce((sum, copy) => sum + copy.bytes, 0) > TOGETHER_BYTES
      ? [newest.id, update?.id]
      : together.map((copy) => copy.id),
  );
  return older.filter((copy) => !kept.has(copy.id)).map((copy) => copy.id);
}

const ageOf = (copy: LibraryCopy, now: string) => Date.parse(now) - Date.parse(copy.madeAt);

export function createLibraryCopies(options: {
  adapter: LibraryCopiesAdapter | undefined;
  db: Database;
  settings: {
    readDeviceValue(key: string): unknown;
    writeDeviceValue(key: string, value: unknown): void;
    deleteDeviceValue(key: string): void;
  };
  now(): string;
  checkRunning(): boolean;
  damaged(damage: LibraryDamage): void;
  reportError(error: unknown): void;
}) {
  const { adapter, db, settings, now } = options;
  const quietMs = adapter?.quietMs ?? QUIET_MS;
  let damage: LibraryDamage | null = null;
  /** From then until the User restarts, nothing takes the place of a copy that may be whole. */
  let damageKnown = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const writesSoFar = () =>
    db.get<{ writes: number }>("SELECT total_changes() AS writes")?.writes ?? 0;
  let writes = writesSoFar();
  let copied = writes;
  let deletions = 0;
  /** `now()` before which a daily copy isn't looked for again. */
  let restUntil = 0;
  let restLimit = DAY_MS;

  const clampRest = (nowMs: number) => {
    if (restUntil - nowMs > restLimit) restUntil = nowMs + restLimit;
  };

  const busy = () =>
    options.checkRunning() ||
    db.get(
      `SELECT 1 FROM meetings WHERE status = 'recording' AND deleted_at IS NULL
       UNION ALL SELECT 1 FROM own_ai_turns WHERE outcome = 'working' AND deleted_at IS NULL
       UNION ALL SELECT 1 FROM documents WHERE status = 'extracting' AND deleted_at IS NULL`,
    ) !== undefined;

  async function found(): Promise<LibraryDamage> {
    damageKnown = true;
    if (damage) return damage;
    try {
      const good = await adapter?.store.newestGood();
      damage ??= { copyMadeAt: good?.madeAt ?? null };
      return damage;
    } catch (error) {
      options.reportError(error);
      // Looked for again when asked again: the copies may be readable by then.
      return { copyMadeAt: null };
    }
  }

  async function due(store: LibraryCopyStore): Promise<boolean> {
    const [newest, ...older] = (await store.list()).filter((copy) => ageOf(copy, now()) >= 0);
    if (!newest) return true;
    const age = ageOf(newest, now());
    if (age < DAY_MS) {
      restUntil = Date.parse(newest.madeAt) + DAY_MS;
      restLimit = DAY_MS;
      return false;
    }
    return (
      writes !== copied ||
      (await store.changedAt()) > newest.madeAt ||
      older.some((copy) => ageOf(copy, now()) >= KEPT_DAYS * DAY_MS)
    );
  }

  async function copy(store: LibraryCopyStore): Promise<void> {
    const replacing = settings.readDeviceValue(REPLACE_ALL) === true;
    if (!replacing && !(await due(store))) return;
    if (closed) return;
    const before = { writes, deletions };
    const outcome = await store.make({ replacing });
    if (closed) return;
    if (outcome !== "made") {
      restUntil = later();
      restLimit = TRY_AGAIN_MS;
      if (outcome === "damaged") options.damaged(await found());
      return;
    }
    if (damageKnown) return;
    copied = before.writes;
    await store.remove(copiesToRemove(await store.list(), now(), replacing));
    if (replacing && !closed && deletions === before.deletions) {
      settings.deleteDeviceValue(REPLACE_ALL);
    }
  }

  const later = () => Date.parse(now()) + TRY_AGAIN_MS;

  async function look(store: LibraryCopyStore): Promise<void> {
    if (damageKnown) return;
    const before = writes;
    writes = writesSoFar();
    const nowMs = Date.parse(now());
    clampRest(nowMs);
    if (writes === before && nowMs >= restUntil && !busy()) await copy(store);
  }

  function next(): void {
    if (closed || !adapter || adapter.paused) return;
    const { store } = adapter;
    timer = setTimeout(() => {
      look(store)
        .catch((error: unknown) => {
          restUntil = later();
          restLimit = TRY_AGAIN_MS;
          options.reportError(error);
        })
        .finally(next);
    }, quietMs);
    timer.unref?.();
  }
  next();

  return {
    /** The User deleted something for good: every copy that may hold it goes with the next one. */
    deletedForGood(): void {
      if (!adapter) return;
      deletions += 1;
      settings.writeDeviceValue(REPLACE_ALL, true);
      restUntil = 0;
    },
    /** Checks after waking whether a copy is due without waiting out a stale future rest. */
    awake(): void {
      if (closed || !adapter || adapter.paused) return;
      clampRest(Date.parse(now()));
    },
    damage: () => damage ?? (damageKnown ? { copyMadeAt: null } : null),
    found,
    close(): void {
      closed = true;
      clearTimeout(timer);
    },
  };
}
