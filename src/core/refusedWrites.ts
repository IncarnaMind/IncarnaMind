/**
 * Work the app goes on with by itself, when the disk or another program refuses a write (#5195):
 * it rests, longer each time, and then tries again. Asked for its next turn at once it would turn
 * without end, and each try can hold the app for seconds while the database is locked.
 */
import { isRecord } from "./errors";
import { type Database, heldByAnotherProcess } from "./storage";
import { unsavedReason } from "./unsavedChanges";

/** Short: a backup or a sync program lets go within seconds, and the User may be waiting to see it. */
const FIRST_WAIT_MS = 1_000;
/** Refused this long, it is no passing lock any more. */
const PASSING_WAIT_MS = 4_000;
const LONGEST_WAIT_MS = 10 * 60_000;

/** Whether a write of the app's own was refused: a User's file it can't read isn't that. */
export const isRefusedWrite = (error: unknown): boolean =>
  isRecord(error) &&
  (error.code === "ENOSPC" ||
    (typeof error.errcode === "number" && unsavedReason(error) !== "other"));

/**
 * Runs `write`, which what comes after it does without, such as the tidying of a Note's rows as it
 * opens: refused, it is left for the next time. Not inside a transaction: half of it would be kept.
 */
export function unlessRefused(db: Database, doing: string, write: () => void): void {
  try {
    db.background(write);
  } catch (error) {
    if (!isRefusedWrite(error)) throw error;
    console.error(`${doing} was refused:`, error);
  }
}

const LOOK_AGAIN_MS = 1_000;

/**
 * Runs `write` once no other program holds the database, unless `closed` before, for work that
 * writes piece after piece: it stands still meanwhile, and the app doesn't.
 */
export async function onceFree(
  db: Database,
  closed: () => boolean,
  write: () => void = () => db.transaction(() => {}),
): Promise<void> {
  while (!closed()) {
    try {
      db.background(write);
      return;
    } catch (error) {
      if (!heldByAnotherProcess(error)) throw error;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, LOOK_AGAIN_MS).unref?.();
    });
  }
}

/** `again` is called after each rest; refused once more, the work rests longer. */
export function createWriteRest(again: () => void, reportError: (error: unknown) => void) {
  let wait = FIRST_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const begin = (): void => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
      try {
        again();
      } catch (error) {
        if (!isRefusedWrite(error)) reportError(error);
        begin();
      }
    }, wait);
    timer.unref?.();
  };
  return {
    begin,
    resting: (): boolean => timer !== null,
    /** Whether the refusals may be a lock let go in a moment, of which nobody need be told. */
    passing: (): boolean => wait <= PASSING_WAIT_MS,
    /** A write was taken: the next rest is a short one again. */
    written(): void {
      wait = FIRST_WAIT_MS;
    },
    /** Ends a rest without `again`: the caller goes on by itself, or closes. */
    end(): void {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      wait = FIRST_WAIT_MS;
    },
  };
}
