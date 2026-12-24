import type { EndedUnkept } from "./leftOutCites";

/** By run, what a check refused for evidence it couldn't keep (#3961). */
export interface UnkeptRuns<T extends { readonly mindId: string }> {
  /** Sentences still to be reported again, by id. */
  readonly unrepaired: Map<string, Map<string, T>>;
  /** Sentences marked not checked after a second refusal. */
  readonly unkept: Map<string, { mindId: string; ids: Map<string, EndedUnkept["reason"]> }>;
  /** Why each sentence was last refused. */
  readonly prevInvalid: Map<string, Map<string, string>>;
}

/**
 * Takes out what a check that ends leaves of them: the sentences still `waiting` to be reported
 * again, and those already `ended` without evidence. A run key that ends in ":" stands for every
 * run it begins, and none for all; with `inside`, sentences outside it wait for their own check's
 * end (#4036).
 */
export function takeUnkept<T extends { readonly mindId: string }>(
  { unrepaired, unkept, prevInvalid }: UnkeptRuns<T>,
  ends: {
    readonly mindId: string;
    readonly runKey: string | undefined;
    readonly landed: ReadonlySet<string> | undefined;
    readonly inside: ReadonlySet<string> | undefined;
  },
): { waiting: T[]; ended: Set<string> } {
  const { mindId, runKey, landed, inside } = ends;
  const runs = new Set([...unrepaired.keys(), ...unkept.keys(), ...prevInvalid.keys()]);
  const keys = [...runs].filter(
    (key) =>
      runKey === undefined || (runKey.endsWith(":") ? key.startsWith(runKey) : key === runKey),
  );
  const waiting = new Map<string, T>();
  const ended = new Set<string>();
  for (const key of keys) {
    const entries = unrepaired.get(key);
    let touched = false;
    for (const [id, entry] of entries ?? []) {
      if (entry.mindId !== mindId || inside?.has(id) === false) continue;
      touched = true;
      entries?.delete(id);
      prevInvalid.get(key)?.delete(id);
      if (!waiting.has(id) && !landed?.has(id)) waiting.set(id, entry);
    }
    if (entries?.size === 0) unrepaired.delete(key);
    if (!inside && (touched || runKey !== undefined)) prevInvalid.delete(key);
    const done = unkept.get(key);
    if (done?.mindId !== mindId) continue;
    for (const [id, reason] of done.ids) {
      if (inside?.has(id) === false) continue;
      if (reason === "evidence-unkept") ended.add(id);
      done.ids.delete(id);
    }
    if (done.ids.size === 0) unkept.delete(key);
  }
  return { waiting: [...waiting.values()], ended };
}
