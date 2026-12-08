import { useMemo } from "react";
import { useAiOutputsStore, useAiOutputsSubscription } from "./aiOutputsStore";
import { type AllItem, allItemsOf } from "./allItems";
import { useCanvases } from "./canvases";
import { useMeetings } from "./meetings";
import { useAppStore } from "./store";

const NO_WRITERS: ReadonlyMap<string, string> = new Map();

/** Every item the User has, as All lists them. */
export function useAllItems(): readonly AllItem[] {
  useAiOutputsSubscription();
  const documents = useAppStore((state) => state.documents);
  const minds = useAppStore((state) => state.minds);
  const canvases = useCanvases((state) => state.canvases);
  const aiOutputs = useAiOutputsStore((state) => state.items);
  const meetings = useMeetings((state) => state.meetings);
  const assignments = useAppStore((state) => state.library?.assignments);
  const documentFolders = useMemo(
    () => new Map(assignments?.map((each) => [each.documentId, each.groupId])),
    [assignments],
  );
  return useMemo(
    () =>
      allItemsOf({
        documents,
        minds,
        canvases,
        aiOutputs,
        meetings,
        writers: NO_WRITERS,
        documentFolders,
      }),
    [documents, minds, canvases, aiOutputs, meetings, documentFolders],
  );
}
