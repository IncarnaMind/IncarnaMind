import { create } from "zustand";
import type { CommandId } from "../../shared/commands";
import { translate } from "../../shared/i18n";
import type { BroughtIn } from "./addedDraft";
import { errorMessage } from "./errors";
import { undid, type Words, type WordsInLine } from "./lineNames";

/**
 * Undo instead of asking (docs/agents/interaction.md, rule 4): a change the User
 * can take back happens at once and goes on this session's stack, offered as
 * the undo line ("Moved “Shortlist” to Finance · Undo", see `UndoLine`) and as
 * ⌘Z / Ctrl+Z outside text, which ⇧⌘Z / Ctrl+Shift+Z (or Ctrl+Y) does again.
 */
export interface Undoable extends BroughtIn {
  /**
   * What happened, said plainly, in the words of the interface language when it is shown, so a
   * switch of language reaches a line already showing. A long name in it is cut in the middle.
   */
  said: WordsInLine;
  /** What was done, for the Edit menu: "Move 3 Documents" makes "Undo Move 3 Documents". */
  name?: Words;
  /** Takes it back. Throws `UndoRefused` when a fix would let it. */
  undo(): Promise<void>;
  /**
   * What the line says once it is taken back, when it couldn't take back all of it as it was:
   * a Folder it kept for what the User put in it since. Null: nothing.
   */
  undoneNote?(): Words | null;
  /**
   * What the line says, with Redo, once it is taken back, when that took away something the User
   * may not be looking at: "Removed 7 Documents". A ⌘Z can reach it long after it was made, from
   * a note. Null: it took nothing away, so there is nothing to do again either.
   */
  takenBack?(): WordsInLine | null;
  /**
   * Where its line shows, when that is where the User acted rather than the
   * sidebar's foot: under an Answer in the assistant (`answerUndoPlace`).
   */
  shownAt?: string;
  /** Does it again once taken back. Without it, taking it back ends what can be redone. */
  redo?(): Promise<void>;
  also?: { label: Words; testId: string; run(): void };
}

/** Where the line of what was done with an Answer in the assistant shows: under that Answer. */
export const answerUndoPlace = (answerId: string) => `answer:${answerId}`;

/**
 * Where a change's line is drawn by the page itself, as an applied edit's line over its paragraph
 * is: it isn't shown at the sidebar's foot as well.
 */
export const pageUndoPlace = "page";

/** An action a line offers that isn't Undo, such as Reopen after a tab closed. */
export interface LineAction {
  label: Words;
  /** Its shortcut, for the tooltip, in the keyboard's own notation. */
  shortcut?: CommandId;
  testId: string;
  run(): void;
}

/** A line that isn't a change: news, with an action when there is one to take. */
export interface ToldLine extends Pick<Undoable, "shownAt"> {
  says: WordsInLine;
  action?: LineAction;
}

/** The one action that lets a refused undo or redo happen. */
export interface UndoFix {
  label: Words;
  run(): Promise<void>;
}

/**
 * An undo or a redo the core can't do, said in the interface's words: with the fix that lets it,
 * it stays on the stack; with none, it never can and leaves it.
 */
export class UndoRefused extends Error {
  constructor(
    readonly said: Words,
    readonly fix: UndoFix | null,
    readonly keep = fix !== null,
  ) {
    super(said((key, params) => translate("en", key, params)));
    this.name = "UndoRefused";
  }
}

/** Why taking a change back, or doing it again, didn't happen. */
export interface UndoProblem {
  step: "undo" | "redo";
  reason: Words;
  fix: UndoFix | null;
}

export type UndoLineState =
  | {
      id: number;
      change: Undoable;
      restored?: true;
      problem?: undefined;
      note?: undefined;
      shownAt?: undefined;
      told?: undefined;
    }
  | {
      id: number;
      problem: UndoProblem;
      shownAt?: string;
      change?: undefined;
      note?: undefined;
      told?: undefined;
    }
  | {
      id: number;
      note: Words;
      busy?: boolean;
      shownAt?: string;
      change?: undefined;
      problem?: undefined;
      told?: undefined;
    }
  | {
      id: number;
      told: ToldLine;
      /** The change its Redo does again, when it says what an Undo took away. */
      redoes?: Undoable;
      shownAt?: string;
      change?: undefined;
      problem?: undefined;
      note?: undefined;
    };

interface UndoState {
  /** The changes ⌘Z takes back, the last one last. */
  done: readonly Undoable[];
  /** The changes ⇧⌘Z does again, the last one taken back last. */
  undone: readonly Undoable[];
  /**
   * Changes on either stack that ⌘Z and ⇧⌘Z pass over for now, each keeping its place, as one made
   * in a Note that doesn't show: Undo and Redo of it by name still run.
   */
  aside: readonly Undoable[];
  /** What the undo line shows: the change just made or done again, or why one didn't happen. */
  line: UndoLineState | null;
  /** The step being taken now, off both stacks until it ends: a key pressed meanwhile waits its turn. */
  running: { step: "undo" | "redo"; change: Undoable } | null;
  /**
   * How many changes are being made in turn now, each of which goes on the stack once it lands: a
   * ⌘Z pressed meanwhile is offered, and waits for them (`makeInTurn`).
   */
  making: number;
  /** The places showing their own undo line now (`UndoLineAt`), each once for every time it shows. */
  places: readonly string[];
  /** Says a place shows its own undo line, until the function it returns is called. */
  showPlace(place: string): () => void;
  /** Puts a change just made on the stack and shows its line; nothing more can be redone. */
  push(change: Undoable): void;
  /** Tracks an existing change without showing a new line or clearing Redo. */
  offer(change: Undoable): void;
  /** ⌘Z and ⇧⌘Z pass over a change on the stacks, or reach it again. */
  setAside(change: Undoable, aside: boolean): void;
  /** Shows a notice in the undo line's place. */
  tell(line: ToldLine): void;
  undo(change?: Undoable): Promise<void>;
  redo(change?: Undoable): Promise<void>;
  /**
   * A change was taken back, or done again, where it was made rather than here, as a note's own
   * ⌘Z takes back its step: it moves to the other stack, so ⌘Z and ⇧⌘Z here go on from there.
   */
  follow(change: Undoable, step: "undo" | "redo"): void;
  /** Takes a change off the stack, once it can't be taken back here any more. */
  withdraw(change: Undoable): void;
  /** Hides the line; the stack stays. */
  dismiss(): void;
  /** Shows a change still on `done` again when no other line is up, without moving it on the stack. */
  show(change: Undoable): void;
  /**
   * A change already made has more to it, made just now: a request's later commands. It goes
   * back on top, past what the User did meanwhile, so ⌘Z takes it back first, and shows its line.
   */
  renew(change: Undoable): void;
}

/** The last change on `stack` that isn't set aside. */
const lastOf = (stack: readonly Undoable[], aside: readonly Undoable[] = []) =>
  stack.findLast((change) => !aside.includes(change));

type Aside = Partial<Pick<UndoState, "aside">>;

/** What ⌘Z takes back next, once the step being taken now has ended: a change being done again is. */
export const nextToUndo = ({
  done,
  running,
  aside,
}: Pick<UndoState, "done" | "running"> & Aside) =>
  running?.step === "redo" ? running.change : lastOf(done, aside);

/**
 * Whether ⌘Z has something to take back now: a change done, one being done again, or one still
 * being made.
 */
export const undoReady = ({
  done,
  making,
  running,
  aside,
}: Pick<UndoState, "done" | "making" | "running"> & Aside) =>
  making > 0 || nextToUndo({ done, running, aside }) !== undefined;

/** What ⇧⌘Z does again next, once the step being taken now has ended: a change being taken back is. */
export const nextToRedo = ({
  undone,
  running,
  aside,
}: Pick<UndoState, "undone" | "running"> & Aside) =>
  running?.step === "undo" && running.change.redo ? running.change : lastOf(undone, aside);

/**
 * Where the line shows: the place its change showed its line (`Undoable.shownAt`), or null for the
 * sidebar's foot. A problem, a note or news whose place no `UndoLineAt` shows goes to the sidebar's foot,
 * so what happened is never out of sight: an Answer has no place for them, and a setup card or a
 * Settings page may have closed.
 */
export function lineShownAt({ line, places }: Pick<UndoState, "line" | "places">): string | null {
  const place = line?.change?.shownAt ?? line?.shownAt ?? null;
  return !line?.change && place !== null && !places.includes(place) ? null : place;
}

/** How long the line shows before it goes by itself. */
export const UNDO_SHOWN_MS = 10_000;

/** Past this, a change still being made says so (docs/agents/interaction.md, rule 8). */
export const SLOW_CHANGE_MS = 1_000;

let lines = 0;
const lineOf = (change: Undoable, restored?: true): UndoLineState => ({
  id: ++lines,
  change,
  ...(restored && { restored }),
});

const takenBackLine = (change: Undoable, says: WordsInLine): UndoLineState => ({
  id: ++lines,
  redoes: change,
  shownAt: change.shownAt,
  told: {
    says,
    action: {
      label: (t) => t("menu.redo"),
      shortcut: "edit.redo",
      testId: "redo-action",
      run: () => {
        // An edit since may have ended what can be redone, under the line still showing.
        if (useUndo.getState().undone.includes(change)) void useUndo.getState().redo(change);
        else useUndo.getState().dismiss();
      },
    },
  },
});

/** Undo and redo run one at a time, in the order asked, so a held ⌘Z steps back change by change. */
let queue: Promise<void> = Promise.resolve();
const inTurn = <T>(step: () => Promise<T>): Promise<T> => {
  const turn = queue.then(step);
  queue = turn.then(
    () => undefined,
    () => undefined,
  );
  return turn;
};

/** Changes begun that go on the stack a moment later, each with what hands it over at once. */
const begun = new Set<() => void>();

/**
 * A change begun that goes on the stack a moment later (a run of arrow-key nudges): it counts as
 * being made, and Undo and Redo hand it over first, so ⌘Z takes it back rather than an earlier
 * change. `handOver` makes it now; call the returned function once it was made by itself.
 */
export function beginChange(handOver: () => void): () => void {
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    begun.delete(take);
    useUndo.setState((state) => ({ making: state.making - 1 }));
  };
  const take = () => {
    end();
    handOver();
  };
  begun.add(take);
  useUndo.setState((state) => ({ making: state.making + 1 }));
  return end;
}

const handOverBegun = () => {
  for (const take of [...begun]) take();
};

/** Waits for the app's already-queued Undo and Redo transitions, before an Answer is regenerated. */
export const undoSettled = (): Promise<void> => queue;

/**
 * Makes a change that goes on the stack once it is done, in turn with Undo and Redo: a ⌘Z
 * pressed while it runs waits for it, then takes it back, never an earlier change.
 */
export const makeInTurn = <T>(make: () => Promise<T>): Promise<T> => {
  useUndo.setState((state) => ({ making: state.making + 1 }));
  const made = inTurn(make);
  const landed = () => useUndo.setState((state) => ({ making: state.making - 1 }));
  made.then(landed, landed);
  return made;
};

export const useUndo = create<UndoState>()((set, get) => {
  /**
   * A refused step: one with a fix stays where it was, to be tried again after the
   * fix; one without can never happen, so it leaves the stack.
   */
  const refused = (step: UndoProblem["step"], change: Undoable, error: unknown) => {
    const fix = error instanceof UndoRefused ? error.fix : null;
    const stack = step === "undo" ? "done" : "undone";
    const reason: Words = error instanceof UndoRefused ? error.said : (t) => errorMessage(error, t);
    set((state) => ({
      ...(error instanceof UndoRefused && error.keep && { [stack]: [...state[stack], change] }),
      line: {
        id: ++lines,
        problem: {
          step,
          reason,
          fix: fix && {
            label: fix.label,
            run: async () => {
              await fix.run();
              if (lastOf(get()[stack], get().aside) === change) await get()[step]();
            },
          },
        },
        ...(change.shownAt && { shownAt: change.shownAt }),
      },
    }));
  };

  return {
    done: [],
    undone: [],
    aside: [],
    line: null,
    running: null,
    making: 0,
    places: [],
    showPlace(place) {
      set((state) => ({ places: [...state.places, place] }));
      return () =>
        set((state) => {
          const at = state.places.indexOf(place);
          return { places: state.places.filter((_, index) => index !== at) };
        });
    },
    push(change) {
      // A command offers the change its action already offered.
      if (get().done.at(-1) === change) return;
      set((state) => ({ done: [...state.done, change], undone: [], line: lineOf(change) }));
    },
    offer(change) {
      if (get().done.includes(change) || get().undone.includes(change)) return;
      set((state) => ({ done: [...state.done, change] }));
    },
    setAside(change, aside) {
      set((state) => {
        if (state.aside.includes(change) === aside) return state;
        if (!aside) return { aside: state.aside.filter((each) => each !== change) };
        const kept = state.done.includes(change) || state.undone.includes(change);
        return kept ? { aside: [...state.aside, change] } : state;
      });
    },
    tell(line) {
      set({ line: { id: ++lines, told: line, shownAt: line.shownAt } });
    },
    undo: (wanted) => {
      handOverBegun();
      return inTurn(async () => {
        const change = wanted ?? lastOf(get().done, get().aside);
        if (!change || !get().done.includes(change)) return;
        set((state) => ({
          done: state.done.filter((each) => each !== change),
          line: null,
          running: { step: "undo", change },
        }));
        try {
          await change.undo();
        } catch (error) {
          if (get().running?.change !== change) return;
          set({ running: null });
          refused("undo", change, error);
          return;
        }
        if (get().running?.change !== change) return;
        const [note, takenBack] = [change.undoneNote?.() ?? null, undid(change, pageUndoPlace)];
        const tookNothing = change.takenBack !== undefined && takenBack === null;
        set((state) => ({
          undone: tookNothing ? state.undone : change.redo ? [...state.undone, change] : [],
          running: null,
          ...(note
            ? { line: { id: ++lines, note, ...(change.shownAt && { shownAt: change.shownAt }) } }
            : change.redo && takenBack && { line: takenBackLine(change, takenBack) }),
        }));
      });
    },
    redo: (wanted) => {
      handOverBegun();
      return inTurn(async () => {
        const change = wanted ?? lastOf(get().undone, get().aside);
        if (!change?.redo || !get().undone.includes(change)) return;
        set((state) => ({
          undone: state.undone.filter((each) => each !== change),
          line: null,
          running: { step: "redo", change },
        }));
        try {
          await change.redo();
        } catch (error) {
          if (get().running?.change !== change) return;
          set({ running: null });
          refused("redo", change, error);
          return;
        }
        if (get().running?.change !== change) return;
        set((state) => ({ done: [...state.done, change], running: null, line: lineOf(change) }));
      });
    },
    follow(change, step) {
      if (step === "undo" && get().done.includes(change)) {
        set((state) => ({
          done: state.done.filter((each) => each !== change),
          undone: [...state.undone, change],
          // ⇧⌘Z reaches this change now, not the one a line's Redo names.
          ...((state.line?.change === change || (state.line?.told && state.line.redoes)) && {
            line: null,
          }),
        }));
      } else if (step === "redo" && get().undone.includes(change)) {
        set((state) => ({
          undone: state.undone.filter((each) => each !== change),
          done: [...state.done, change],
        }));
      }
    },
    withdraw(change) {
      set((state) => ({
        done: state.done.filter((each) => each !== change),
        undone: state.undone.filter((each) => each !== change),
        aside: state.aside.filter((each) => each !== change),
        ...(state.running?.change === change && { running: null }),
        ...(state.line?.change === change && { line: null }),
      }));
    },
    dismiss: () => set({ line: null }),
    show: (change) =>
      set((s) => (s.line === null && s.done.includes(change) ? { line: lineOf(change, true) } : s)),
    renew(change) {
      set((state) => ({
        done: [...state.done.filter((each) => each !== change), change],
        undone: [],
        line: lineOf(change),
      }));
    },
  };
});

/**
 * Runs changes that each go on the stack as they are made, then leaves them there as one step:
 * Undo takes them back last first, Redo does them again in order.
 */
export async function asOneStep(
  words: Pick<Undoable, "said" | "name">,
  run: () => Promise<void>,
): Promise<void> {
  const before = useUndo.getState().done.length;
  await run();
  const steps = useUndo.getState().done.slice(before);
  if (steps.length < 2) return;
  for (const step of steps) useUndo.getState().withdraw(step);
  useUndo.getState().push({
    ...words,
    undo: async () => {
      for (const step of [...steps].reverse()) await step.undo();
    },
    // What any step couldn't take back as it was, such as a Meeting's audio (#1253), is said too.
    undoneNote: () => {
      const notes = steps.flatMap((step) => step.undoneNote?.() ?? []);
      if (notes.length === 0) return null;
      return (t) =>
        notes.map((note) => note(t)).reduce((first, then) => t("undo.notes", { first, then }));
    },
    redo: async () => {
      for (const step of steps) await step.redo?.();
    },
  });
}

/**
 * Whether a key goes to something the User types in, whose ⌘Z is its own: a
 * field that takes text, or editable text such as the note. A checkbox or a
 * button does not.
 */
export function typesText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NOT_TEXT.has(target.type);
  return target instanceof HTMLTextAreaElement || target.isContentEditable;
}

const NOT_TEXT = new Set(
  "button checkbox color file hidden image radio range reset submit".split(" "),
);

/**
 * Says a change is being made now, before it starts, so a long one shows at once; the line goes
 * when `done` is called, unless something else has said since. A line it covered comes back while
 * its change still stands: one shown before the core answers says what it did (#231).
 */
export function showWorking(said: Words): () => void {
  const covered = useUndo.getState().line;
  const shown = ++lines;
  useUndo.setState({ line: { id: shown, note: said, busy: true } });
  return () => {
    const { line, done } = useUndo.getState();
    const stands = done.some((change) => change === covered?.change);
    if (line?.id === shown) useUndo.setState({ line: stands ? covered : null });
  };
}

/**
 * Makes a change; one that takes longer than a second says what it is doing on the undo line,
 * where what it did shows next, until it is done.
 */
export async function sayWhileSlow<T>(said: Words, work: () => Promise<T>): Promise<T> {
  let end = () => {};
  const timer = setTimeout(() => {
    end = showWorking(said);
  }, SLOW_CHANGE_MS);
  return work().finally(() => {
    clearTimeout(timer);
    end();
  });
}
