import { create } from "zustand";

/**
 * The first `selector` inside the closest ancestor of `from` that has one: with one Note open in two
 * groups, the one in `from`'s own group (#3988).
 */
export function nearestTo<T extends Element>(from: Element | null, selector: string): T | null {
  for (let at = from?.parentElement ?? null; at; at = at.parentElement) {
    const found = at.querySelector<T>(selector);
    if (found) return found;
  }
  return null;
}

/**
 * Puts the keyboard in the Note's input, where ⌘J asks with the words selected as context: at the
 * Note's foot, or at the column's foot while it is open (#3677); the one nearest `near` when given.
 */
export function focusNoteAsk(mindId: string, near: Element | null = null): void {
  const own = `[data-note-ask-input="${CSS.escape(mindId)}"]`;
  const field =
    nearestTo<HTMLTextAreaElement>(near, own) ??
    document.querySelector<HTMLTextAreaElement>(own) ??
    document.querySelector<HTMLTextAreaElement>("[data-note-ask-input]");
  field?.focus();
}

/**
 * Words given back to the Note's input, which takes them once (#3765). `after`: they go after what
 * is typed there, on a line of their own, rather than only into an empty input.
 */
export const useEditedRequests = create<{
  byMind: Readonly<Record<string, { words: string; after: boolean }>>;
}>(() => ({ byMind: {} }));

/** Puts a sent request's words back in the Note's input, to change and send as a new request. */
export function editRequest(mindId: string, words: string): void {
  useEditedRequests.setState((state) => ({
    byMind: { ...state.byMind, [mindId]: { words, after: false } },
  }));
}

/**
 * Keeps words the User wrote for a message that has gone, in the input after what it holds, and
 * after any kept before that the input hasn't taken yet.
 */
export function keepInInput(mindId: string, words: string): void {
  useEditedRequests.setState((state) => {
    const waiting = state.byMind[mindId];
    const kept = waiting?.after ? `${waiting.words}\n${words}` : words;
    return { byMind: { ...state.byMind, [mindId]: { words: kept, after: true } } };
  });
}

/** What the input holds once it takes words given back: `typed`, then those on a line of their own. */
export function withGivenBack(typed: string, given: { words: string; after: boolean }): string {
  if (typed.trim() === "") return given.words;
  return given.after ? `${typed.trimEnd()}\n${given.words}` : typed;
}
