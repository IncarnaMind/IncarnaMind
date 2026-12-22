/**
 * Whether a file's check was only made by keeping the results of an earlier version (#4972): nobody
 * pressed Check on it and nothing in it has changed since, so it can go once a newer version has
 * its results. Kept in the check's settings, as only its document knows of every change to it.
 */
import type * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../../api";

export const UNTOUCHED_KEY = "onlyKept";

const settingsOf = (doc: Y.Doc) => doc.getMap<unknown>(MIND_SETTINGS_FIELD);

export const isUntouched = (doc: Y.Doc): boolean => settingsOf(doc).get(UNTOUCHED_KEY) === true;

export function setUntouched(doc: Y.Doc, untouched = true): void {
  if (untouched) settingsOf(doc).set(UNTOUCHED_KEY, true);
  else settingsOf(doc).delete(UNTOUCHED_KEY);
}

/** An edit of a check, which is no longer untouched once the edit changes something. */
export const changing =
  <T>(change: (doc: Y.Doc) => T) =>
  (doc: Y.Doc, transaction: Y.Transaction): T => {
    const untouched = isUntouched(doc);
    const result = change(doc);
    if (untouched && transaction.changed.size > 0) setUntouched(doc, false);
    return result;
  };
