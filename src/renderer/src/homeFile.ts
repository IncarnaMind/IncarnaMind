import { useEffect, useMemo, useState } from "react";
import type { CheckItemState, Document } from "../../core/api";
import { addedDraft } from "./addedDraft";
import { core } from "./core";
import { useDocumentVersions } from "./documentVersions";
import type { HomeFile } from "./homeNextStep";
import { useJustAdded } from "./justAdded";
import { useLastChecked, waitingFile } from "./lastChecked";
import { useAppStore } from "./store";

const READ_AGAIN_MS = 300;

const newestToCheck = (
  documents: readonly Document[],
  added: ReadonlySet<string>,
  checked: { documentId: string | null; at: string },
  waiting: string | null,
  adds: readonly ReadonlySet<string>[],
): Document | null => {
  const draft = addedDraft(documents, added, waiting, adds);
  if (draft && draft.id === waiting) return draft;
  const cameAt = (file: Document) =>
    file.id === checked.documentId && checked.at > file.createdAt ? checked.at : file.createdAt;
  return documents.reduce<Document | null>(
    (newest, each) =>
      (each.handedBy !== null || each === draft || each.id === checked.documentId) &&
      each.status === "ready" &&
      (!newest || cameAt(each) > cameAt(newest))
        ? each
        : newest,
    null,
  );
};

/**
 * The file the User's AI handed over, the User added as their draft or the User checked, the last
 * of them, with its Check's state from the one query every item's state comes from (#4170): its
 * check is kept with the file, so no Note on Home holds it.
 */
export function useFileToCheck(): HomeFile | null {
  const documents = useAppStore((state) => state.documents);
  const { last: added, adds } = useJustAdded();
  const checked = useLastChecked();
  const waiting = waitingFile(checked);
  const file = useMemo(
    () => newestToCheck(documents, added, checked, waiting, adds),
    [documents, added, checked, waiting, adds],
  );
  const [state, setState] = useState<CheckItemState | null>(null);
  const documentId = file?.id ?? null;
  const contentHash = file?.contentHash ?? null;
  const versions = useDocumentVersions();
  // biome-ignore lint/correctness/useExhaustiveDependencies: another file's state is never this one's
  useEffect(() => setState(null), [documentId, contentHash]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again once a Document its results may rest on has another version
  useEffect(() => {
    if (documentId === null || contentHash === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      core
        .checkStates([{ kind: "file", documentId, contentHash }])
        .then(([found]) => {
          if (live) setState(found ?? null);
        })
        .catch((error: unknown) => {
          if (live) useAppStore.getState().reportError(error);
        });
    };
    read();
    const off = core.on("checkDoc.changed", (changed) => {
      if (changed.of.kind !== "file" || changed.of.documentId !== documentId) return;
      clearTimeout(timer);
      timer = setTimeout(read, READ_AGAIN_MS);
    });
    return () => {
      live = false;
      clearTimeout(timer);
      off();
    };
  }, [documentId, contentHash, versions]);
  if (!file || !state) return null;
  const at = [
    file.createdAt,
    state.checkedAt ?? "",
    checked.documentId === file.id ? checked.at : "",
  ].reduce((last, each) => (each > last ? each : last));
  const addedWith = added.has(file.id) || file.id === waiting ? { addedWith: added } : {};
  return {
    documentId: file.id,
    name: file.name,
    at,
    state,
    ...(file.kind === "xlsx" && { workbook: true as const }),
    ...addedWith,
  };
}
