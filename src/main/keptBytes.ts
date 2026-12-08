/**
 * What a run of the User's own AI keeps of one request, in bytes, counted where it is kept, so that
 * no stream grows what IncarnaMind holds without growing the count (#3955). `readJsonLines` counts
 * each message its `counted` keeps whole, as the message's bytes, and while it reads that message
 * what is kept of it counts already. A piece kept of any other message counts where it is kept:
 * with `add` for one kept to the request's end, with `hold` for one kept until it is let go, and
 * with `told` for what a Note's conversation keeps of each step it is told.
 */
import type { OwnAiProgress } from "../core/adapters";

/** About what one more entry of a list, a Set or a Map holds beside its own bytes. */
const ENTRY_BYTES = 64;

const bytesOf = (text: string) => Buffer.byteLength(text);

export interface KeptBytes {
  /** The most it may keep of one request; past it, the run is stopped. */
  readonly max: number;
  readonly over: boolean;
  /** A piece kept to the request's end: its bytes, and an entry's. */
  add(piece: string): void;
  /** `bytes` kept under `key` until it is let go (0), in place of what `key` held before. */
  hold(key: string, bytes: number): void;
  /**
   * What the conversation keeps of a step (`ownAiConversations`): a step of words, which words
   * that go on from the last step's only grow; a step of the AI's own work, once for its id, with
   * its output counted once by its id (replacing an earlier count for that id); a thought's text,
   * likewise by its id; a call of IncarnaMind's server, as `called`; the models offered, in place
   * of those before. Of the rest it keeps one at a time, or nothing.
   */
  told(step: OwnAiProgress): void;
  /**
   * A call of IncarnaMind's server, of which the conversation keeps a step once the server hears
   * it: its whole input counts, for what the line names, and the words after it make a new step.
   */
  called(input?: Record<string, unknown>): void;
  /** A new request in the same run: what the last one kept no longer counts; what is held still does. */
  reset(): void;
  /** Reads a message, counted whole as `bytes` unless null: what `read` keeps of it counts already. */
  read<T>(bytes: number | null, read: () => T): T;
}

export function keptBytes(max: number): KeptBytes {
  let bytes = 0;
  const held = new Map<string, number>();
  let whole = false;
  // The words of the last step, while it is one of words, and what their pieces counted.
  let words: string | null = null;
  let wordsCounted = 0;
  const wholeSteps = new Set<string>();
  const keyed = new Map<string, number>();
  const draftBytes = new Map<string, number>();
  const add = (piece: string) => {
    if (!whole) bytes += bytesOf(piece) + ENTRY_BYTES;
  };
  const replace = (key: string, text: string, overhead = 0) => {
    const before = keyed.get(key) ?? 0;
    if (whole) {
      bytes -= before;
      keyed.delete(key);
      return;
    }
    const after = text === "" ? 0 : bytesOf(text) + overhead;
    bytes += after - before;
    if (after === 0) keyed.delete(key);
    else keyed.set(key, after);
  };
  const hold = (key: string, now: number) => {
    const after = now > 0 ? now + bytesOf(key) + ENTRY_BYTES : 0;
    bytes += after - (held.get(key) ?? 0);
    if (after === 0) held.delete(key);
    else held.set(key, after);
  };
  const said = (text: string) => {
    const goesOn = words !== null && text.startsWith(words);
    const more = goesOn ? bytesOf(text.slice(words?.length ?? 0)) : bytesOf(text) + ENTRY_BYTES;
    words = text;
    if (!goesOn) wordsCounted = 0;
    if (whole) {
      // Its whole message counts the step now.
      bytes -= wordsCounted;
      wordsCounted = 0;
      return;
    }
    bytes += more;
    wordsCounted += more;
  };
  const called = (input?: Record<string, unknown>) => {
    words = null;
    if (input) add(JSON.stringify(input));
  };
  return {
    max,
    get over() {
      return bytes > max;
    },
    add,
    hold,
    called,
    told(step) {
      switch (step.kind) {
        case "said":
          said(step.text);
          return;
        case "own":
          words = null;
          if (step.state === "dropped") {
            wholeSteps.delete(step.id);
            replace(`step ${step.id}`, "");
            replace(`output ${step.id}`, "");
            return;
          }
          if (whole) {
            wholeSteps.add(step.id);
            replace(`step ${step.id}`, "");
          } else if (!wholeSteps.has(step.id)) {
            replace(`step ${step.id}`, `${step.id}${JSON.stringify(step.action)}`, ENTRY_BYTES);
          }
          if (step.output !== undefined) replace(`output ${step.id}`, step.output);
          return;
        case "tool":
          called(step.input);
          return;
        case "models":
          hold("models", bytesOf(JSON.stringify(step.models)));
          return;
        case "draft": {
          let added = 0;
          for (const change of step.changes) {
            if (change.textDelta) added += bytesOf(change.textDelta);
          }
          const next = (draftBytes.get(step.callId) ?? 0) + added;
          draftBytes.set(step.callId, next);
          hold(`draft ${step.callId}`, next);
          return;
        }
        case "draftEnd":
          draftBytes.delete(step.callId);
          hold(`draft ${step.callId}`, 0);
          return;
        case "thinking":
          if (step.id !== undefined) {
            words = null;
            if (step.text !== undefined) replace(`thought ${step.id}`, step.text, ENTRY_BYTES);
          }
          return;
        case "heard":
        case "compacting":
        case "compacted":
        case "writing":
        case "quoting":
        case "model":
        case "mode":
        case "modeRefused":
        case "taken":
        case "answered":
        case "background":
        case "outside":
        case "removedAutorun":
          return;
      }
      const unhandled: never = step;
      return unhandled;
    },
    reset() {
      bytes = [...held.values()].reduce((sum, each) => sum + each, 0);
      wholeSteps.clear();
      keyed.clear();
      words = null;
      wordsCounted = 0;
    },
    read(counted, read) {
      if (counted !== null) bytes += counted;
      whole = counted !== null;
      try {
        return read();
      } finally {
        whole = false;
      }
    },
  };
}

/** What a Set's or Map's entry under `key` holds, as `hold` counts a piece of its own. */
export const entryBytes = (key: string) => bytesOf(key) + ENTRY_BYTES;

/** Passes each step on once `kept` has counted what the conversation keeps of it. */
export const told =
  (kept: KeptBytes, progress: (step: OwnAiProgress) => void) => (step: OwnAiProgress) => {
    kept.told(step);
    progress(step);
  };
