/**
 * Work the app goes on with by itself, when the disk or another program refuses a write (#5195):
 * it rests, longer each time, and then tries again. Asked for its next turn at once it would turn
 * without end, and each try can hold the app for seconds while the database is locked.
 */
import { isRecord } from "./errors";
import { unsavedReason } from "./unsavedChanges";

const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 10 * 60_000;

/** Whether a write of the app's own was refused: a User's file it can't read isn't that. */
export const isRefusedWrite = (error: unknown): boolean =>
  isRecord(error) &&
  (error.code === "ENOSPC" ||
    (typeof error.errcode === "number" && unsavedReason(error) !== "other"));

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
