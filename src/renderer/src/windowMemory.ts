import { useComposer, withReloaded } from "./composer";
import { followShownConversation, showKeptConversation } from "./conversations";
import { logCaught } from "./errorLog";
import { useNoteColumns, withReloadedNoteDrafts } from "./noteConversations";
import { useAppStore } from "./store";

/**
 * What the window keeps through a reload of its page (#1500), when a failure in it was too
 * wide to draw again in place: what is typed in its composer and per-Note inputs, and the
 * conversation the assistant shows, which the window's layout keeps (#258).
 */
const DRAFTS_KEY = "incarnamind.window.drafts";
const NOTE_DRAFTS_KEY = "incarnamind.window.noteDrafts";

/** Whether the window follows the assistant's moves, once per page however often it is installed. */
let following = false;

/**
 * Logs the key and the kind of error only: a JSON error's message quotes the text it read, which
 * is what the User typed (#1732).
 */
function logUnkept(doing: "read" | "keep", key: string, error: unknown): void {
  const kind = error instanceof Error ? error.name : typeof error;
  logCaught(new Error(`Couldn't ${doing} ${key} for a reload: ${kind}`));
}

function read(key: string): unknown {
  try {
    const text = sessionStorage.getItem(key);
    return text === null ? null : (JSON.parse(text) as unknown);
  } catch (error) {
    logUnkept("read", key, error);
    return null;
  }
}

/** The keys whose last write failed: a store that stays full is logged once, not at each keystroke. */
const unkept = new Set<string>();

function write(key: string, value: unknown): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
    unkept.delete(key);
  } catch (error) {
    // Not kept, then: a reload starts without it.
    if (!unkept.has(key)) logUnkept("keep", key, error);
    unkept.add(key);
  }
}

/** Puts back what a reload of the page left, and keeps it as it changes. */
export function installWindowMemory(): void {
  // Only the window's own page writes the layout: other pages import the conversations module too.
  if (!following) {
    following = true;
    followShownConversation();
  }
  useComposer.setState((state) => ({ drafts: withReloaded(state.drafts, read(DRAFTS_KEY)) }));
  useComposer.subscribe((state, previous) => {
    if (state.drafts !== previous.drafts) write(DRAFTS_KEY, state.drafts);
  });
  useNoteColumns.setState((state) => ({
    draftByMind: withReloadedNoteDrafts(state.draftByMind, read(NOTE_DRAFTS_KEY)),
  }));
  useNoteColumns.subscribe((state, previous) => {
    if (state.draftByMind !== previous.draftByMind) write(NOTE_DRAFTS_KEY, state.draftByMind);
  });

  // The window's layout is read after the page draws: the conversation it keeps shows once it is.
  let restored = false;
  const restore = () => {
    if (restored) return;
    const layout = useAppStore.getState().layout;
    if (!layout) return;
    restored = true;
    if (layout.conversationId !== null) void showKeptConversation(layout.conversationId);
  };
  useAppStore.subscribe(restore);
  restore();
}
