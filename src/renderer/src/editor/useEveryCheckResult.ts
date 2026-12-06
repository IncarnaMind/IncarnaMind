import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import {
  everyCheckResultOf,
  observeEveryCheckResult,
  setEveryCheckResult as setInDoc,
} from "../../../shared/everyCheckResult";

/** A reply's or a file's choice, which the window keeps: their check documents are read here only. */
const useKept = create<{ byKey: Readonly<Record<string, boolean>> }>(() => ({ byKey: {} }));

/**
 * Whether a check shows every result (#3358): a Note's, as its document holds it, here or from
 * elsewhere; a reply's or a file's (`key`, its check's target id), as this window holds it.
 */
export function useEveryCheckResult(source: Y.Doc | string): boolean {
  const key = typeof source === "string" ? source : null;
  const kept = useKept((state) => (key === null ? false : state.byKey[key] === true));
  const doc = typeof source === "string" ? null : source;
  const [shown, setShown] = useState(() => (doc ? everyCheckResultOf(doc) : false));
  useEffect(() => {
    if (!doc) return;
    setShown(everyCheckResultOf(doc));
    return observeEveryCheckResult(doc, () => setShown(everyCheckResultOf(doc)));
  }, [doc]);
  return key === null ? shown : kept;
}

/** Shows every result of the check, or only those that need a look. */
export function setEveryCheckResult(source: Y.Doc | string, every: boolean): void {
  if (typeof source !== "string") {
    setInDoc(source, every);
    return;
  }
  useKept.setState((state) => ({ byKey: { ...state.byKey, [source]: every } }));
}
