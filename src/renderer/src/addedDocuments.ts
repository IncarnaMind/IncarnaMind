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
import type { LiveDocument } from "../../shared/citations";
import { nameInLine } from "../../shared/naming";
import { readsOtherwise, versionsNow } from "../../shared/readAlike";
import type { Translate } from "./notCheckedWords";

const CLOSED_KEY = "addedDocumentsClosed";

/** The Documents that could change one check, by id. */
export interface SinceCheck {
  added: readonly string[];
  changed: readonly string[];
  /** Those with a picture read since. */
  pictures: readonly string[];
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
  const pictures = new Set(each.flatMap((check) => check.pictures));
  return {
    added: [...added],
    changed: [...changed].filter((id) => !added.has(id)),
    pictures: [...pictures].filter((id) => !added.has(id) && !changed.has(id)),
  };
}

/** "“Prices v2” added since these checks". */
export function sinceWords(
  { added, changed, pictures }: SinceCheck,
  documents: readonly { id: string; name: string }[],
  t: Translate,
  language: Language,
): string {
  const all = [...added, ...changed, ...pictures];
  const [only] = all.length === 1 ? all : [];
  const count = new Intl.NumberFormat(language).format(all.length);
  const kinds = [
    ...(added.length > 0 ? (["checks.added"] as const) : []),
    ...(changed.length > 0 ? (["checks.changed"] as const) : []),
    ...(pictures.length > 0 ? (["checks.pictures"] as const) : []),
  ];
  const [key = "checks.changed", ...others] = kinds;
  if (only !== undefined) {
    const name = documents.find(({ id }) => id === only)?.name;
    return name === undefined ? t(`${key}.one`) : t(`${key}.named`, { name: nameInLine(name) });
  }
  return t(others.length > 0 ? "checks.changedOrAdded" : key, { count });
}

/** What closing the line closes: each Document it counted, at its version. */
export const closedKeys = (
  { added, changed, pictures }: SinceCheck,
  documents: readonly { id: string; contentHash: string }[],
): string[] =>
  [...added, ...changed, ...pictures].map(
    (id) => `${id}@${documents.find((each) => each.id === id)?.contentHash ?? ""}`,
  );

/**
 * Whether the line was closed for every Document it counts now, as each reads. One added was kept
 * by its id alone before #5027: it stays closed.
 */
export function closedFor(
  { added, changed, pictures }: SinceCheck,
  documents: readonly LiveDocument[],
  closed: ReadonlySet<string>,
): boolean {
  const versions = versionsNow(documents);
  const closedAsItReads = new Set(
    [...closed].flatMap((key) => {
      const at = key.lastIndexOf("@");
      const id = key.slice(0, at);
      return at > 0 && !readsOtherwise(versions, id, key.slice(at + 1)) ? [id] : [];
    }),
  );
  return (
    added.every((id) => closed.has(id) || closedAsItReads.has(id)) &&
    [...changed, ...pictures].every((id) => closedAsItReads.has(id))
  );
}

export function setAdded(mindId: string, found: readonly DocumentsAddedSince[] | null) {
  useAddedDocuments.setState((state) => {
    const byMind = { ...state.byMind };
    if (found === null) delete byMind[mindId];
    else {
      byMind[mindId] = Object.fromEntries(
        found.map(({ checkId, documentIds, changed = [], pictures = [] }) => [
          checkId,
          { added: documentIds, changed, pictures },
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
