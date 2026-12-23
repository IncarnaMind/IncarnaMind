import { logCaught } from "./errorLog";

/**
 * JSON kept by key in one of the page's own stores. What can't be read or kept is logged by the
 * key and the kind of error only: a JSON error's message quotes the text it read, which is what the
 * User typed (#1732). `named` is how the log calls a key.
 */
export function storedIn(store: () => Storage, named: (key: string) => string = (key) => key) {
  /** The keys whose last write failed: a store that stays full is logged once, not at each keystroke. */
  const unkept = new Set<string>();

  function log(doing: "read" | "keep", key: string, error: unknown): void {
    const kind = error instanceof Error ? error.name : typeof error;
    logCaught(new Error(`Couldn't ${doing} ${named(key)}: ${kind}`));
  }

  return {
    read(key: string): unknown {
      try {
        const text = store().getItem(key);
        return text === null ? null : (JSON.parse(text) as unknown);
      } catch (error) {
        log("read", key, error);
        return null;
      }
    },

    write(key: string, value: unknown): void {
      try {
        if (value === null) store().removeItem(key);
        else store().setItem(key, JSON.stringify(value));
        unkept.delete(key);
      } catch (error) {
        if (!unkept.has(key)) log("keep", key, error);
        unkept.add(key);
      }
    },
  };
}
