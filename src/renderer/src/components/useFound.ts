import { useEffect, useRef, useState } from "react";
import { keepsPreviousFound } from "../finding";

/** How long typing pauses before the words inside are searched for. */
const WORDS_DELAY_MS = 120;

/** What the core found for one query; `failed` holds why it couldn't search. */
interface Found<T> {
  query: string;
  items: readonly T[];
  failed?: { error: unknown };
}

/** Asks the core once typing pauses; each answer stays until the next arrives. */
export function useFound<T>(
  searching: boolean,
  text: string,
  search: (text: string) => Promise<readonly T[]>,
  delayMs = WORDS_DELAY_MS,
): Found<T> | null {
  const [found, setFound] = useState<Found<T> | null>(null);
  const latest = useRef(search);
  latest.current = search;
  useEffect(() => {
    if (!searching) return;
    let current = true;
    const timer = setTimeout(() => {
      latest.current(text).then(
        (items) => current && setFound({ query: text, items }),
        (error: unknown) => current && setFound({ query: text, items: [], failed: { error } }),
      );
    }, delayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [searching, text, delayMs]);
  return searching && found && keepsPreviousFound(found.query, text) ? found : null;
}
