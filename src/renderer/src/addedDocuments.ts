/**
 * Documents added or changed since the checks of a Note or a file (#993): the checks they could
 * change, as the core counts them (`documentsAddedSinceChecks`), for the line on the check's card
 * and each check's own. Closing the line keeps it closed for the Documents it counted, in a Note's
 * settings or, for a file, in this window: one added or changed later shows it again.
 */
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import { type DocumentsAddedSince, MIND_SETTINGS_FIELD } from "../../core/api";
import type { Language } from "../../core/language";
import { nameInLine } from "../../shared/naming";
import type { Translate } from "./notCheckedWords";

const CLOSED_KEY = "addedDocumentsClosed";

/** The Documents that could change one check, by id. */
export interface SinceCheck {
  added: readonly string[];
  changed: readonly string[];
}

type SinceByCheck = Readonly<Record<string, SinceCheck>>;

interface AddedDocumentsState {
  /** By Note, or by a file's check. */
  byMind: Readonly<Record<string, SinceByCheck>>;
}

export const useAddedDocuments = create<AddedDocumentsState>()(() => ({ byMind: {} }));

/** Those of all the checks, each once: one added since a check is new to the rest too. */
export function documentsSince(checks: SinceByCheck | undefined): SinceCheck {
  const each = Object.values(checks ?? {});
  const added = new Set(each.flatMap((check) => check.added));
  const changed = new Set(each.flatMap((check) => check.changed));
  return { added: [...added], changed: [...changed].filter((id) => !added.has(id)) };
}

/** "“Prices v2” added since these checks". */
export function sinceWords(
  { added, changed }: SinceCheck,
  documents: readonly { id: string; name: string }[],
  t: Translate,
  language: Language,
): string {
  const only = added.length + changed.length === 1 ? (added[0] ?? changed[0]) : undefined;
  const count = new Intl.NumberFormat(language).format(added.length + changed.length);
  if (only !== undefined) {
    const key = added.length > 0 ? "checks.added" : "checks.changed";
    const name = documents.find(({ id }) => id === only)?.name;
    return name === undefined ? t(`${key}.one`) : t(`${key}.named`, { name: nameInLine(name) });
  }
  if (added.length > 0 && changed.length > 0) return t("checks.changedOrAdded", { count });
  return t(added.length > 0 ? "checks.added" : "checks.changed", { count });
}

/** What closing the line closes: a Document added, by its id; one changed, by its version too. */
export const closedKeys = (
  { added, changed }: SinceCheck,
  documents: readonly { id: string; contentHash: string }[],
): string[] => [
  ...added,
  ...changed.map((id) => `${id}@${documents.find((each) => each.id === id)?.contentHash ?? ""}`),
];

export function setAdded(mindId: string, found: readonly DocumentsAddedSince[] | null) {
  useAddedDocuments.setState((state) => {
    const byMind = { ...state.byMind };
    if (found === null) delete byMind[mindId];
    else {
      byMind[mindId] = Object.fromEntries(
        found.map(({ checkId, documentIds, changed = [] }) => [
          checkId,
          { added: documentIds, changed },
        ]),
      );
    }
    return { byMind };
  });
}

/** A file's closed lines, by its check, which the window keeps: its check document is only read here. */
const useClosedOfFiles = create<Readonly<Record<string, readonly string[]>>>(() => ({}));

const NONE: ReadonlySet<string> = new Set();

const closedOf = (doc: Y.Doc): ReadonlySet<string> => {
  const value = doc.getMap<unknown>(MIND_SETTINGS_FIELD).get(CLOSED_KEY);
  return new Set(
    Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [],
  );
};

export function useClosedAdded(source: Y.Doc | string): ReadonlySet<string> {
  const doc = typeof source === "string" ? null : source;
  const ofFile = useClosedOfFiles((state) =>
    typeof source === "string" ? state[source] : undefined,
  );
  const [closed, setClosed] = useState(() => (doc ? closedOf(doc) : NONE));
  useEffect(() => {
    if (!doc) return;
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    const changed = () => setClosed(closedOf(doc));
    changed();
    settings.observe(changed);
    return () => settings.unobserve(changed);
  }, [doc]);
  return doc ? closed : new Set(ofFile);
}

export function closeAdded(source: Y.Doc | string, keys: readonly string[]): void {
  if (typeof source === "string") useClosedOfFiles.setState({ [source]: keys });
  else source.getMap<unknown>(MIND_SETTINGS_FIELD).set(CLOSED_KEY, [...keys]);
}
