import { useEffect, useMemo, useState } from "react";
import type { CheckItemState, Document } from "../../core/api";
import { core } from "./core";
import type { HomeFile } from "./homeNextStep";
import { useAppStore } from "./store";

const READ_AGAIN_MS = 300;

const newestHanded = (documents: readonly Document[]): Document | null =>
  documents.reduce<Document | null>(
    (newest, each) =>
      each.handedBy !== null &&
      each.status === "ready" &&
      (!newest || each.createdAt > newest.createdAt)
        ? each
        : newest,
    null,
  );

/**
 * The file the User's AI handed over last, with its Check's state from the one query every
 * item's state comes from (#4170): its check is kept with the file, so no Note on Home holds it.
 */
export function useNewestHandedFile(): HomeFile | null {
  const documents = useAppStore((state) => state.documents);
  const handed = useMemo(() => newestHanded(documents), [documents]);
  const [state, setState] = useState<CheckItemState | null>(null);
  const documentId = handed?.id ?? null;
  const contentHash = handed?.contentHash ?? null;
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
  if (!handed || !state) return null;
  const at =
    state.checkedAt && state.checkedAt > handed.createdAt ? state.checkedAt : handed.createdAt;
  return { documentId: handed.id, name: handed.name, at, state };
}
