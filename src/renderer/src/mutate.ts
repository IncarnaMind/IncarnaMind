/**
 * Optimistic mutations with rollback and in-place problem lines (#231,
 * docs/designs/interaction-system.md C.7, DESIGN.md Problems).
 *
 * `mutate` changes the store at once, sends the change to the core, and if the
 * core refuses puts the store back and shows one plain problem line where the
 * User acted. Active in-flight overlays keep unrelated core snapshots from
 * flickering a pending change back before the core confirms it. After a refusal
 * the lists are read again once nothing waits, so the window shows what the core holds.
 */
import { create } from "zustand";
import { errorLine } from "./errorDetails";
import { describeError } from "./errors";
import type { Words } from "./lineNames";
import { useNotices } from "./notices";

export type ActionPlace = "library" | "deleted" | "sidebar" | "home" | "viewer";
export type OverlayScope = "documents" | "minds" | "library" | "canvases" | "deleted";

export interface ActionProblem {
  id: number;
  place: ActionPlace;
  message: Words;
  action: {
    label: Words;
    run(): void | Promise<void>;
    testId?: string;
  };
  title?: string;
}

export type NewActionProblem = Omit<ActionProblem, "id">;

interface ActionProblemsState {
  /** At most one active problem per place, newest last. */
  problems: readonly ActionProblem[];
  /** Mounted `ActionProblemLine` places, each once per mounted instance. */
  places: readonly ActionPlace[];
  showPlace(place: ActionPlace): () => void;
  show(problem: NewActionProblem, fallbackError?: unknown): void;
  clear(place: ActionPlace): void;
  dismiss(id: number): void;
  reset(): void;
}

let problemIds = 0;

export const useActionProblems = create<ActionProblemsState>()((set, get) => ({
  problems: [],
  places: [],
  showPlace(place) {
    set((state) => ({ places: [...state.places, place] }));
    return () =>
      set((state) => {
        const at = state.places.indexOf(place);
        return at < 0 ? state : { places: state.places.filter((_, index) => index !== at) };
      });
  },
  show(problem, fallbackError) {
    const { places } = get();
    const target: ActionPlace | null = places.includes(problem.place)
      ? problem.place
      : places.includes("sidebar")
        ? "sidebar"
        : null;
    if (target === null) {
      if (fallbackError !== undefined) useNotices.getState().showError(fallbackError);
      return;
    }
    const next: ActionProblem = { ...problem, place: target, id: ++problemIds };
    set((state) => ({
      problems: [...state.problems.filter((each) => each.place !== target), next],
    }));
  },
  clear(place) {
    if (!get().problems.some((each) => each.place === place)) return;
    set((state) => ({ problems: state.problems.filter((each) => each.place !== place) }));
  },
  dismiss(id) {
    set((state) => ({ problems: state.problems.filter((each) => each.id !== id) }));
  },
  reset() {
    set({ problems: [], places: [] });
  },
}));

/** Where the User is acting right now, from focus; falls back to `fallback`. */
export function activeActionPlace(fallback: ActionPlace = "library"): ActionPlace {
  const surface =
    typeof document !== "undefined"
      ? document.activeElement?.closest<HTMLElement>("[data-surface]")?.getAttribute("data-surface")
      : null;
  if (
    surface === "library" ||
    surface === "deleted" ||
    surface === "sidebar" ||
    surface === "home" ||
    surface === "viewer"
  ) {
    return surface;
  }
  return fallback;
}

const NON_RETRYABLE_CLASSES = new Set(["InvalidInputError", "NotFoundError"]);

/** Builds one plain problem line with one action (Try again when retryable, else Dismiss). */
export function mutationProblem(
  place: ActionPlace,
  error: unknown,
  retry?: () => unknown,
): NewActionProblem {
  const described = describeError(error);
  const canRetry =
    retry !== undefined &&
    !described.directInvalidInput &&
    !described.stale &&
    !described.programError &&
    (described.className === null || !NON_RETRYABLE_CLASSES.has(described.className));
  return {
    place,
    message: (t) => errorLine(t, described),
    ...(described.message && !described.wording && !described.programError
      ? { title: described.message }
      : {}),
    action: canRetry
      ? {
          label: (t) => t("undo.tryAgain"),
          testId: "action-problem-action",
          run: () => void retry(),
        }
      : {
          label: (t) => t("error.dismiss"),
          testId: "action-problem-action",
          run: () => undefined,
        },
  };
}

/** Coordinates an in-flight `mutate` call with Undo so an already-undone refusal never re-reverts. */
export interface MutationControl {
  /** Set to true if the User undoes this change before `call()` settles. */
  undone: boolean;
  /** Called if `call()` refuses (e.g. to withdraw the Undoable step from the stack). */
  onRefused?: () => void;
  /** Resolves to `true` once `call()` succeeds, or `false` if it refuses. */
  readonly settled: Promise<boolean>;
  /** Stops the active in-flight overlay immediately (called when Undo reverts locally). */
  stopOverlay(): void;
  /** Internal: marks `call()` settled. */
  _settle(ok: boolean): void;
  /** Internal: binds overlay cleanup. */
  _bindOverlay(stop: () => void): void;
}

export function createMutationControl(): MutationControl {
  let resolveSettled: (ok: boolean) => void = () => undefined;
  const settled = new Promise<boolean>((resolve) => {
    resolveSettled = resolve;
  });
  let stopOverlayFn: () => void = () => undefined;
  let settledFlag = false;
  return {
    undone: false,
    settled,
    stopOverlay() {
      stopOverlayFn();
    },
    _settle(ok) {
      if (settledFlag) return;
      settledFlag = true;
      resolveSettled(ok);
    },
    _bindOverlay(stop) {
      stopOverlayFn = stop;
    },
  };
}

export interface MutateOptions<T> {
  /** Changes the store immediately. */
  apply(): void;
  /** Puts the store back if the core refuses (skipped if `control.undone` is true). */
  revert(): void;
  /** Sends the change to the core. */
  call(): Promise<T>;
  /**
   * Formats a refusal as one in-place problem line; return null to suppress (handled by caller).
   * When omitted, uses `place` with `mutationProblem`, or falls back to `useNotices`.
   */
  problem?: (error: unknown) => NewActionProblem | null;
  /** Where the action happened; clears any prior problem there on apply. */
  place?: ActionPlace;
  /** Re-applied over incoming core snapshots while `call()` is in flight to prevent flicker. */
  overlay?: () => void;
  /** Which core lists `overlay` touches; omit to reapply on every list update. */
  overlayScopes?: readonly OverlayScope[];
  /** Coordinates refusal with an optimistic Undo step. */
  control?: MutationControl;
}

export type MutateResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

interface ActiveOverlay {
  apply: () => void;
  scopes?: readonly OverlayScope[];
}

const activeOverlays = new Set<ActiveOverlay>();

/** Reads one of the core's lists into this window; `still` says whether it may still be shown. */
export type ReadAgain = (still: () => boolean) => Promise<unknown>;

const readers = new Set<ReadAgain>();
/** Changes the core hasn't answered yet, and how many were ever sent. */
let waiting = 0;
let sent = 0;
let readingDue = false;
let reading = false;

/** The store of a list the User changes says how to read it again after a refusal. */
export function onReadAgain(read: ReadAgain): void {
  readers.add(read);
}

async function readOnceQuiet(): Promise<void> {
  if (reading) return;
  reading = true;
  try {
    while (readingDue && waiting === 0) {
      readingDue = false;
      const before = sent;
      const still = () => sent === before;
      await Promise.all([...readers].map((read) => read(still)));
      if (!still()) readingDue = true;
    }
  } catch (error) {
    useNotices.getState().showError(error);
  } finally {
    reading = false;
  }
}

/**
 * The core refused a change, or left it alone, so what this window showed first may be wrong: once
 * no change waits, its lists are read again and the window shows what the core holds.
 */
export function readAgainOnceQuiet(): void {
  readingDue = true;
  void readOnceQuiet();
}

/** Counts a change as waiting until `work` has also put back what the core refused. */
async function whileWaiting<T>(work: () => Promise<T>): Promise<T> {
  waiting += 1;
  sent += 1;
  try {
    return await work();
  } finally {
    waiting -= 1;
    void readOnceQuiet();
  }
}

interface Start<T> {
  refused: boolean;
  before(): T;
}

const starts = new Map<string, Start<unknown>>();

/**
 * What an item had before a change, for taking it back. A change made while an earlier one of the
 * same thing (`key`) waits starts from what that one shows, unless the core then refuses it: from
 * what was there before it.
 */
export function startOf<T>(key: string, shown: T, control: MutationControl): () => T {
  const earlier = starts.get(key) as Start<T> | undefined;
  const own: Start<T> = {
    refused: false,
    before: () => (earlier?.refused ? earlier.before() : shown),
  };
  starts.set(key, own);
  void control.settled.then((ok) => {
    own.refused = !ok;
    if (starts.get(key) === own) starts.delete(key);
  });
  return own.before;
}

/** Re-applies active in-flight optimistic overlays matching `scope` (or all when omitted). */
export function reapplyPendingOverlays(scope?: OverlayScope | readonly OverlayScope[]): void {
  if (activeOverlays.size === 0) return;
  if (!scope) {
    for (const entry of activeOverlays) entry.apply();
    return;
  }
  // A matching overlay may also write another list, so expand `touched` as we go to keep later
  // overlays on that list in registration order.
  const touched = new Set<OverlayScope>(typeof scope === "string" ? [scope] : scope);
  let all = false;
  for (const entry of activeOverlays) {
    if (!all && entry.scopes && !entry.scopes.some((each) => touched.has(each))) continue;
    entry.apply();
    if (!entry.scopes) all = true;
    else for (const each of entry.scopes) touched.add(each);
  }
}

/**
 * Holds an overlay active while `work` is in flight so core events cannot flicker back. When
 * `work` is refused, the lists are read again as after a refused `mutate`.
 */
export async function withOverlay<T>(
  overlay: () => void,
  work: () => Promise<T>,
  scopes?: readonly OverlayScope[],
): Promise<T> {
  const entry: ActiveOverlay = { apply: overlay, ...(scopes && { scopes }) };
  activeOverlays.add(entry);
  return whileWaiting(async () => {
    try {
      return await work();
    } catch (error) {
      readingDue = true;
      throw error;
    } finally {
      activeOverlays.delete(entry);
    }
  });
}

/**
 * Applies a change to the store at once, sends it to the core, and on refusal rolls it back
 * and reports one plain problem line where the action was taken.
 */
export async function mutate<T>(options: MutateOptions<T>): Promise<MutateResult<T>> {
  const { apply, revert, call, problem, place, overlay, overlayScopes, control } = options;
  if (place) useActionProblems.getState().clear(place);
  const entry: ActiveOverlay | null = overlay
    ? { apply: overlay, ...(overlayScopes && { scopes: overlayScopes }) }
    : null;
  const stopOverlay = () => {
    if (entry) activeOverlays.delete(entry);
  };
  if (entry) activeOverlays.add(entry);
  control?._bindOverlay(stopOverlay);
  apply();
  return whileWaiting(async () => {
    try {
      const value = await call();
      stopOverlay();
      control?._settle(true);
      return { ok: true, value };
    } catch (error) {
      readingDue = true;
      stopOverlay();
      control?._settle(false);
      if (control?.undone) {
        control.onRefused?.();
        return { ok: false, error };
      }
      revert();
      reapplyPendingOverlays();
      control?.onRefused?.();
      if (problem) {
        const shown = problem(error);
        if (shown) useActionProblems.getState().show(shown, error);
      } else if (place) {
        useActionProblems.getState().show(mutationProblem(place, error), error);
      } else {
        useNotices.getState().showError(error);
      }
      return { ok: false, error };
    }
  });
}
