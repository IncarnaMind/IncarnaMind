import { emptyRequest, type PassRequest } from "./libraryHelpers";

/** What to look at: everything, Linked folders whole, or paths. */
export interface PassChange {
  all?: boolean;
  folders?: Iterable<string>;
  paths?: Iterable<string>;
}

/** The wait after a pass that failed, doubled for each one that failed before it. */
const AGAIN_MS = 2_000;

/**
 * Changes reported to the Library but not yet looked at: one pass takes them all. What a pass that
 * failed was to look at (the disk was full, or the database locked) waits here again (#5195).
 */
export function createPassQueue(options: {
  run(taken: PassRequest): Promise<void>;
  /** Told when a pass is queued, and when it is over. */
  begin(): void;
  end(): void;
  reportError(error: unknown): void;
  /** The longest wait after passes that failed. */
  retryMs: number;
}) {
  let pending = emptyRequest();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let closed = false;

  const add = (change: PassChange) => {
    if (change.all) pending.all = true;
    for (const id of change.folders ?? []) pending.folders.add(id);
    for (const path of change.paths ?? []) pending.paths.add(path);
  };

  const failed = (taken: PassRequest, error: unknown) => {
    options.reportError(error);
    if (closed) return;
    add(taken);
    clearTimeout(again);
    again = setTimeout(queue, Math.min(AGAIN_MS * 2 ** failures++, options.retryMs));
    again.unref?.();
  };

  function queue(): void {
    if (timer) return;
    clearTimeout(again);
    options.begin();
    // A moment's wait, so paths reported together (a folder renamed) go in one pass.
    timer = setTimeout(() => {
      timer = undefined;
      const taken = pending;
      pending = emptyRequest();
      options
        .run(taken)
        .then(
          () => {
            failures = 0;
          },
          (error: unknown) => failed(taken, error),
        )
        .finally(options.end);
    }, 20);
    timer.unref?.();
  }

  return {
    /** Queues a pass over what `change` names, merged with any other queued meanwhile. */
    request(change: PassChange): void {
      if (closed) return;
      add(change);
      queue();
    },
    paths: (): ReadonlySet<string> => pending.paths,
    close(): void {
      closed = true;
      clearTimeout(again);
      if (!timer) return;
      clearTimeout(timer);
      timer = undefined;
      options.end();
    },
  };
}
