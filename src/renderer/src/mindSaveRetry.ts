import { describeError } from "./errors";
import { useNotices } from "./notices";

/** Shows one save failure notice and returns a callback that dismisses it once the save lands. */
export function showMindSaveNotice(error: unknown): () => void {
  const notices = useNotices.getState();
  notices.showError(error);
  const { message, reason, log } = describeError(error);
  const match = useNotices
    .getState()
    .errors.find((each) => each.message === message && each.reason === reason && each.log === log);
  const id = match?.id ?? null;
  return () => {
    if (id !== null) useNotices.getState().dismissError(id);
  };
}

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 15_000;

const PERMANENT_SEND_KEYS = new Set([
  "error.mind.notFound",
  "error.mind.newerVersion",
  "error.mind.newerVersionEdit",
  "error.mind.readOnly",
  "error.mind.invalidUpdate",
]);

/** Whether a failed `applyMindUpdate` can never succeed by retrying (deleted, read-only, invalid). */
export function isPermanentSendFailure(error: unknown): boolean {
  const { className, wording } = describeError(error);
  if (wording?.key === "error.mind.missedChange") return false;
  if (wording && PERMANENT_SEND_KEYS.has(wording.key)) return true;
  return (
    className === "NotFoundError" ||
    className === "MindReadOnlyError" ||
    className === "InvalidInputError"
  );
}

/** Copies whose last send failed and has not landed yet: `flushMindUpdates` stays false while any stand. */
const behindByMind = new Map<string, Set<object>>();

export const hasBehindCopy = (mindId: string): boolean => (behindByMind.get(mindId)?.size ?? 0) > 0;

/**
 * Tracks whether one Mind copy is behind the core after a failed save, schedules whole-copy
 * retries with growing rest, shows at most one failure until a send lands, and clears on recovery.
 */
export function createMindSaveRetry(
  mindId: string,
  hooks: {
    canRetry(): boolean;
    retry(): void;
    failed(error: unknown): void;
    onRecovered?(): void;
  },
) {
  let behind = false;
  let shownFailure = false;
  let delay = FIRST_RETRY_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const token = {};

  const markBehind = (value: boolean) => {
    behind = value;
    const set = behindByMind.get(mindId);
    if (value) {
      if (set) set.add(token);
      else behindByMind.set(mindId, new Set([token]));
    } else if (set) {
      set.delete(token);
      if (set.size === 0) behindByMind.delete(mindId);
    }
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    if (!behind || timer !== null || !hooks.canRetry()) return;
    const wait = delay;
    timer = setTimeout(() => {
      timer = null;
      delay = Math.min(delay * 2, MAX_RETRY_MS);
      if (behind && hooks.canRetry()) hooks.retry();
    }, wait);
  };

  return {
    get isBehind() {
      return behind;
    },
    clearTimer,
    onLanded() {
      const wasBehind = behind || shownFailure;
      markBehind(false);
      shownFailure = false;
      delay = FIRST_RETRY_MS;
      if (wasBehind) hooks.onRecovered?.();
    },
    onFailed(error: unknown) {
      if (isPermanentSendFailure(error)) {
        markBehind(false);
        clearTimer();
      } else {
        markBehind(true);
        schedule();
      }
      if (!shownFailure) {
        shownFailure = true;
        hooks.failed(error);
      }
    },
    onCloseFailed(error: unknown) {
      if (!shownFailure) {
        shownFailure = true;
        hooks.failed(error);
      }
    },
    dispose() {
      clearTimer();
      markBehind(false);
    },
  };
}
