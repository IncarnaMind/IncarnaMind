import { useEffect, useMemo, useState } from "react";
import type { CheckItemState, Document } from "../../core/api";
import { addedDraft } from "./addedDraft";
import { core } from "./core";
import type { HomeFile } from "./homeNextStep";
import { useJustAdded } from "./justAdded";
import { useAppStore } from "./store";

const READ_AGAIN_MS = 300;

const newestToCheck = (
  documents: readonly Document[],
  added: ReadonlySet<string>,
): Document | null => {
  const draft = addedDraft(documents, added);
  return documents.reduce<Document | null>(
    (newest, each) =>
      (each.handedBy !== null || each === draft) &&
      each.status === "ready" &&
      (!newest || each.createdAt > newest.createdAt)
        ? each
        : newest,
    null,
  );
};

/**
 * The file the User's AI handed over last, or the draft the User added since, with its Check's
 * state from the one query every item's state comes from (#4170): its check is kept with the
 * file, so no Note on Home holds it.
 */
export function useFileToCheck(): HomeFile | null {
  const documents = useAppStore((state) => state.documents);
  const added = useJustAdded((state) => state.last);
  const file = useMemo(() => newestToCheck(documents, added), [documents, added]);
  const [state, setState] = useState<CheckItemState | null>(null);
  const documentId = file?.id ?? null;
  const contentHash = file?.contentHash ?? null;
  useEffect(() => {
    setState(null);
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
  }, [documentId, contentHash]);
  if (!file || !state) return null;
  const at = state.checkedAt && state.checkedAt > file.createdAt ? state.checkedAt : file.createdAt;
  const addedWith = added.has(file.id) ? { addedWith: added } : {};
  return { documentId: file.id, name: file.name, at, state, ...addedWith };
}
